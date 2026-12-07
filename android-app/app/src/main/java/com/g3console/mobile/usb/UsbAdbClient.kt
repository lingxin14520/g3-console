package com.g3console.mobile.usb

import android.content.Context
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.io.File
import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.interfaces.RSAPublicKey
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Pure Kotlin USB Host ADB protocol client for DJI Goggles 3 (no phone root required).
 * Implements CNXN / AUTH (RSA 2048) / OPEN / OKAY / WRTE / CLSE over Android UsbDeviceConnection.
 */
class UsbAdbClient(
    private val context: Context,
    private val device: UsbDevice,
    private val conn: UsbDeviceConnection
) {
    companion object {
        private const val A_CNXN = 0x4e584e43
        private const val A_AUTH = 0x48545541
        private const val A_OPEN = 0x4e45504f
        private const val A_OKAY = 0x59414b4f
        private const val A_CLSE = 0x45534c43
        private const val A_WRTE = 0x45545257
        private const val AUTH_TOKEN = 1
        private const val AUTH_SIGNATURE = 2
        private const val AUTH_RSAPUBLICKEY = 3
        private const val ADB_VERSION = 0x01000000
        private const val MAX_PAYLOAD = 256 * 1024

        fun findAdbInterface(device: UsbDevice): Triple<UsbInterface, UsbEndpoint, UsbEndpoint>? {
            for (i in 0 until device.interfaceCount) {
                val iface = device.getInterface(i)
                if (iface.interfaceClass == 0xFF && iface.interfaceSubclass == 0x42 && iface.interfaceProtocol == 0x01) {
                    var epOut: UsbEndpoint? = null
                    var epIn: UsbEndpoint? = null
                    for (j in 0 until iface.endpointCount) {
                        val ep = iface.getEndpoint(j)
                        if (ep.type == UsbConstants.USB_ENDPOINT_XFER_BULK) {
                            if (ep.direction == UsbConstants.USB_DIR_OUT) epOut = ep
                            else if (ep.direction == UsbConstants.USB_DIR_IN) epIn = ep
                        }
                    }
                    if (epOut != null && epIn != null) return Triple(iface, epOut, epIn)
                }
            }
            return null
        }
    }

    private data class AdbPacket(val cmd: Int, val arg0: Int, val arg1: Int, val data: ByteArray)

    inner class AdbStream(val localId: Int) {
        @Volatile var remoteId: Int = 0
        val closed = AtomicBoolean(false)
        val openLatch = LinkedBlockingQueue<Boolean>(1)
        val okayQueue = LinkedBlockingQueue<Boolean>(64)
        val incoming = LinkedBlockingQueue<ByteArray>()

        fun write(bytes: ByteArray) {
            if (closed.get()) throw IllegalStateException("ADB stream closed")
            var offset = 0
            while (offset < bytes.size && !closed.get()) {
                val chunk = minOf(maxDataSize, bytes.size - offset)
                val slice = bytes.copyOfRange(offset, offset + chunk)
                sendPacket(A_WRTE, localId, remoteId, slice)
                okayQueue.poll(5, TimeUnit.SECONDS)
                offset += chunk
            }
        }

        fun readChunk(timeoutMs: Long = 500): ByteArray? = incoming.poll(timeoutMs, TimeUnit.MILLISECONDS)

        fun close() {
            if (closed.compareAndSet(false, true)) {
                if (remoteId != 0) {
                    try { sendPacket(A_CLSE, localId, remoteId, ByteArray(0)) } catch (_: Exception) {}
                }
                streams.remove(localId)
            }
        }
    }

    private lateinit var usbInterface: UsbInterface
    private lateinit var epOut: UsbEndpoint
    private lateinit var epIn: UsbEndpoint
    private val writeLock = Any()
    private val nextLocalId = AtomicInteger(1)
    private val streams = ConcurrentHashMap<Int, AdbStream>()
    private val connected = AtomicBoolean(false)
    private var readerThread: Thread? = null
    @Volatile var maxDataSize: Int = 4096

    fun connect(): String {
        val found = findAdbInterface(device)
            ?: throw IllegalStateException("未找到 ADB USB 接口，请先点击「一键开启 ADB」。")
        usbInterface = found.first
        epOut = found.second
        epIn = found.third
        if (!conn.claimInterface(usbInterface, true)) {
            throw IllegalStateException("无法占用 ADB USB 接口。")
        }

        val keyPair = loadOrCreateRsaKeyPair()
        sendPacket(A_CNXN, ADB_VERSION, MAX_PAYLOAD, "host::features=shell_v2,cmd\u0000".toByteArray())

        var sentSig = false
        var banner = "DJI Goggles 3"
        while (true) {
            val pkt = readPacket(8000) ?: throw IllegalStateException("ADB 握手超时。")
            when (pkt.cmd) {
                A_AUTH -> {
                    if (pkt.arg0 == AUTH_TOKEN) {
                        if (!sentSig) {
                            sentSig = true
                            val sig = signToken(keyPair, pkt.data)
                            sendPacket(A_AUTH, AUTH_SIGNATURE, 0, sig)
                        } else {
                            val pub = encodeAdbPublicKey(keyPair.public as RSAPublicKey)
                            sendPacket(A_AUTH, AUTH_RSAPUBLICKEY, 0, pub)
                        }
                    }
                }
                A_CNXN -> {
                    maxDataSize = minOf(MAX_PAYLOAD, maxOf(4096, pkt.arg1))
                    banner = String(pkt.data, Charsets.UTF_8).trimEnd('\u0000')
                    connected.set(true)
                    startReaderLoop()
                    return banner
                }
            }
        }
    }

    fun isConnected(): Boolean = connected.get()

    fun openStream(destination: String): AdbStream {
        check(connected.get()) { "ADB 未连接" }
        val localId = nextLocalId.getAndIncrement()
        val stream = AdbStream(localId)
        streams[localId] = stream
        sendPacket(A_OPEN, localId, 0, "$destination\u0000".toByteArray())
        val ok = stream.openLatch.poll(5, TimeUnit.SECONDS) == true
        if (!ok) {
            streams.remove(localId)
            throw IllegalStateException("打开 ADB 流失败：$destination")
        }
        return stream
    }

    fun shell(command: String, timeoutMs: Long = 8000): String {
        val stream = openStream("shell:$command")
        val out = ByteArrayOutputStream()
        val deadline = System.currentTimeMillis() + timeoutMs
        while (!stream.closed.get() && System.currentTimeMillis() < deadline) {
            val chunk = stream.readChunk(150)
            if (chunk != null) out.write(chunk)
        }
        // Drain remaining chunks
        while (true) {
            val chunk = stream.incoming.poll() ?: break
            out.write(chunk)
        }
        stream.close()
        return out.toString("UTF-8")
    }

    fun close() {
        connected.set(false)
        streams.values.forEach { it.close() }
        streams.clear()
        readerThread?.interrupt()
        try { conn.releaseInterface(usbInterface) } catch (_: Exception) {}
        try { conn.close() } catch (_: Exception) {}
    }

    private fun startReaderLoop() {
        readerThread = Thread {
            while (connected.get()) {
                val pkt = readPacket(1000) ?: continue
                when (pkt.cmd) {
                    A_OKAY -> {
                        val s = streams[pkt.arg1] ?: continue
                        if (s.remoteId == 0) {
                            s.remoteId = pkt.arg0
                            s.openLatch.offer(true)
                        } else {
                            s.okayQueue.offer(true)
                        }
                    }
                    A_WRTE -> {
                        val s = streams[pkt.arg1]
                        if (s != null && !s.closed.get()) {
                            s.incoming.offer(pkt.data)
                            sendPacket(A_OKAY, s.localId, pkt.arg0, ByteArray(0))
                        }
                    }
                    A_CLSE -> {
                        val s = streams.remove(pkt.arg1)
                        if (s != null) {
                            s.openLatch.offer(false)
                            s.closed.set(true)
                        }
                    }
                }
            }
        }.apply { isDaemon = true; start() }
    }

    private fun sendPacket(cmd: Int, arg0: Int, arg1: Int, data: ByteArray) {
        var sum = 0
        for (b in data) sum += (b.toInt() and 0xFF)
        val header = ByteBuffer.allocate(24).order(ByteOrder.LITTLE_ENDIAN).apply {
            putInt(cmd)
            putInt(arg0)
            putInt(arg1)
            putInt(data.size)
            putInt(sum)
            putInt(cmd xor -1)
        }.array()
        synchronized(writeLock) {
            conn.bulkTransfer(epOut, header, header.size, 3000)
            if (data.isNotEmpty()) {
                conn.bulkTransfer(epOut, data, data.size, 5000)
            }
        }
    }

    private fun readPacket(timeoutMs: Int): AdbPacket? {
        val header = ByteArray(24)
        val n = conn.bulkTransfer(epIn, header, 24, timeoutMs)
        if (n < 24) return null
        val bb = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN)
        val cmd = bb.int; val arg0 = bb.int; val arg1 = bb.int; val len = bb.int
        val data = if (len > 0) {
            val buf = ByteArray(len)
            var got = 0
            while (got < len) {
                val r = conn.bulkTransfer(epIn, buf, got, len - got, 3000)
                if (r <= 0) break
                got += r
            }
            buf
        } else ByteArray(0)
        return AdbPacket(cmd, arg0, arg1, data)
    }

    private fun loadOrCreateRsaKeyPair(): KeyPair {
        val privFile = File(context.filesDir, "adb_rsa_priv.pk8")
        val pubFile = File(context.filesDir, "adb_rsa_pub.x509")
        if (privFile.exists() && pubFile.exists()) {
            val kf = KeyFactory.getInstance("RSA")
            return KeyPair(
                kf.generatePublic(X509EncodedKeySpec(pubFile.readBytes())),
                kf.generatePrivate(PKCS8EncodedKeySpec(privFile.readBytes()))
            )
        }
        val kp = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        privFile.writeBytes(kp.private.encoded)
        pubFile.writeBytes(kp.public.encoded)
        return kp
    }

    private fun signToken(kp: KeyPair, token: ByteArray): ByteArray {
        val sig = Signature.getInstance("SHA1withRSA")
        sig.initSign(kp.private)
        sig.update(token)
        return sig.sign()
    }

    /** Encodes an RSA-2048 public key in Android ADB's RSAPublicKey struct format + Base64. */
    private fun encodeAdbPublicKey(pub: RSAPublicKey): ByteArray {
        val numWords = 64 // 2048 bits / 32
        val r32 = BigInteger.ONE.shiftLeft(32)
        val n = pub.modulus
        val n0inv = r32.subtract(n.modInverse(r32)).toInt()
        val rr = BigInteger.ONE.shiftLeft(2048 * 2).mod(n)

        val bb = ByteBuffer.allocate(524).order(ByteOrder.LITTLE_ENDIAN)
        bb.putInt(numWords)
        bb.putInt(n0inv)
        var rem = n
        for (i in 0 until numWords) {
            val dr = rem.divideAndRemainder(r32)
            bb.putInt(dr[1].toInt())
            rem = dr[0]
        }
        rem = rr
        for (i in 0 until numWords) {
            val dr = rem.divideAndRemainder(r32)
            bb.putInt(dr[1].toInt())
            rem = dr[0]
        }
        bb.putInt(pub.publicExponent.toInt())
        val b64 = Base64.encodeToString(bb.array(), Base64.NO_WRAP)
        return "$b64 g3-mobile-console\u0000".toByteArray(Charsets.UTF_8)
    }
}
