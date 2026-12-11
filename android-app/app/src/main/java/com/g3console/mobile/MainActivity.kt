package com.g3console.mobile

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbManager
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.g3console.mobile.browser.ViaBrowserActivity
import com.g3console.mobile.cast.ScreenCastService
import com.g3console.mobile.control.GogglesInputReader
import com.g3console.mobile.usb.DumlAdbEnabler
import com.g3console.mobile.usb.G3SessionHolder
import com.g3console.mobile.usb.NatartosController
import com.g3console.mobile.usb.UsbAdbClient
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MainActivity : AppCompatActivity() {
    companion object {
        private const val ACTION_USB_PERMISSION = "com.g3console.mobile.USB_PERMISSION"
        private val VIA_PACKAGES = listOf("mark.via", "mark.via.gp", "mark.via.lite")
    }

    private lateinit var usbManager: UsbManager
    private lateinit var tvStatus: TextView
    private lateinit var tvLog: TextView
    private lateinit var etLanUrl: EditText
    private lateinit var btnToggleStick: Button
    private lateinit var btnSwitchMode: Button

    private var pendingUsbAction: ((UsbDevice) -> Unit)? = null
    private var pendingCastTarget = "usb"

    private val logListener: (String) -> Unit = { msg -> runOnUiThread { appendLog(msg) } }

    private val projectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK && result.data != null) {
            val svc = Intent(this, ScreenCastService::class.java).apply {
                action = ScreenCastService.ACTION_START
                putExtra(ScreenCastService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(ScreenCastService.EXTRA_DATA, result.data)
                putExtra(ScreenCastService.EXTRA_TARGET, pendingCastTarget)
                putExtra(ScreenCastService.EXTRA_LAN_URL, etLanUrl.text.toString().trim())
                putExtra(ScreenCastService.EXTRA_HEIGHT, 720)
            }
            ContextCompat.startForegroundService(this, svc)
            tvStatus.text = if (pendingCastTarget == "usb") {
                "正在 USB 直投手机屏幕到 G3 眼镜，现在可切换到 Via 浏览器或任意 App！"
            } else {
                "正在局域网推流手机屏幕到电脑端 G3 控制台。"
            }
        } else {
            appendLog("用户取消了录屏授权。")
        }
    }

    private val usbReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == ACTION_USB_PERMISSION) {
                @Suppress("DEPRECATION")
                val device: UsbDevice? = intent.getParcelableExtra(UsbManager.EXTRA_DEVICE)
                val granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
                if (granted && device != null) {
                    val action = pendingUsbAction
                    pendingUsbAction = null
                    action?.invoke(device)
                } else {
                    appendLog("未授予 USB 访问权限。")
                }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        usbManager = getSystemService(Context.USB_SERVICE) as UsbManager
        tvStatus = findViewById(R.id.tvStatus)
        tvLog = findViewById(R.id.tvLog)
        etLanUrl = findViewById(R.id.etLanUrl)
        btnToggleStick = findViewById(R.id.btnToggleStick)
        btnSwitchMode = findViewById(R.id.btnSwitchMode)

        G3SessionHolder.addLogListener(logListener)
        val filter = IntentFilter(ACTION_USB_PERMISSION)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(usbReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(usbReceiver, filter)
        }

        findViewById<Button>(R.id.btnEnableAdb).setOnClickListener {
            withGogglesUsb { device ->
                runBg("正在通过 DUML 开启 ADB…") {
                    val conn = usbManager.openDevice(device) ?: throw IllegalStateException("无法打开 USB 设备")
                    try {
                        DumlAdbEnabler.enableAdb(device, conn) { G3SessionHolder.log(it) }
                    } finally {
                        try { conn.close() } catch (_: Exception) {}
                    }
                }
            }
        }

        findViewById<Button>(R.id.btnConnectG3).setOnClickListener {
            withGogglesUsb { device ->
                runBg("正在通过 USB 连接 G3 ADB…") {
                    G3SessionHolder.disconnect()
                    val conn = usbManager.openDevice(device) ?: throw IllegalStateException("无法打开 USB 设备")
                    val client = UsbAdbClient(applicationContext, device, conn)
                    val banner = client.connect()
                    G3SessionHolder.adb = client
                    G3SessionHolder.log("G3 已连接：$banner")
                    runOnUiThread { tvStatus.text = "DJI Goggles 3 已连接，可启动 Natartos 或直接投屏。" }
                }
            }
        }

        findViewById<Button>(R.id.btnStartNatartos).setOnClickListener {
            val adb = G3SessionHolder.adb
            if (adb == null || !adb.isConnected()) {
                appendLog("请先点击「连接 G3」。")
                return@setOnClickListener
            }
            runBg("正在启动 Natartos…") {
                NatartosController.startSession(adb) { G3SessionHolder.log(it) }
            }
        }

        findViewById<Button>(R.id.btnCastUsb).setOnClickListener {
            if (G3SessionHolder.adb?.isConnected() != true) {
                appendLog("请先通过 Type-C 连接 G3 眼镜并启动 Natartos。")
                return@setOnClickListener
            }
            pendingCastTarget = "usb"
            requestScreenCapture()
        }

        findViewById<Button>(R.id.btnCastLan).setOnClickListener {
            val url = etLanUrl.text.toString().trim()
            if (!url.startsWith("g3pair://") || !url.substringAfter("#","").matches(Regex("[a-f0-9]{64}"))) {
                appendLog("请粘贴桌面端生成的完整一次会话配对链接。")
                return@setOnClickListener
            }
            pendingCastTarget = "lan"
            requestScreenCapture()
        }

        findViewById<Button>(R.id.btnStopCast).setOnClickListener {
            startService(Intent(this, ScreenCastService::class.java).apply { action = ScreenCastService.ACTION_STOP })
            tvStatus.text = "投屏已停止。"
        }

        findViewById<Button>(R.id.btnOpenRealVia).setOnClickListener { openRealViaOrFallback() }
        findViewById<Button>(R.id.btnOpenBuiltinVia).setOnClickListener {
            startActivity(Intent(this, ViaBrowserActivity::class.java))
        }

        findViewById<Button>(R.id.btnEnableAccessibility).setOnClickListener {
            appendLog("请在系统无障碍设置中启用「G3 眼镜操控手机」。")
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        }

        btnToggleStick.setOnClickListener {
            if (GogglesInputReader.isRunning()) {
                GogglesInputReader.stop()
                btnToggleStick.text = "开启眼镜操控"
            } else {
                val adb = G3SessionHolder.adb
                if (adb == null || !adb.isConnected()) {
                    appendLog("请先连接 G3 眼镜再开启眼镜摇杆操控。")
                    return@setOnClickListener
                }
                GogglesInputReader.start(adb) { ev ->
                    runOnUiThread { tvStatus.text = "眼镜摇杆：$ev" }
                }
                btnToggleStick.text = "停止眼镜操控"
            }
        }

        btnSwitchMode.setOnClickListener {
            if (G3SessionHolder.controlMode == "cursor") {
                G3SessionHolder.controlMode = "scroll"
                btnSwitchMode.text = "当前操控模式：刷网页/Via 上下滚动（点此切换为虚拟光标模式）"
            } else {
                G3SessionHolder.controlMode = "cursor"
                btnSwitchMode.text = "当前操控模式：虚拟光标 + 点击（点此切换为刷网页滚动模式）"
            }
        }
    }

    private fun openRealViaOrFallback() {
        for (pkg in VIA_PACKAGES) {
            val launch = packageManager.getLaunchIntentForPackage(pkg)
            if (launch != null) {
                appendLog("已拉起本机 Via 浏览器（$pkg），后台投屏与眼镜操控将持续生效。")
                startActivity(launch)
                return
            }
        }
        appendLog("手机未安装 Via 浏览器 APK，已自动打开内置极简 Via 浏览器。")
        startActivity(Intent(this, ViaBrowserActivity::class.java))
    }

    private fun requestScreenCapture() {
        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        projectionLauncher.launch(mpm.createScreenCaptureIntent())
    }

    private fun withGogglesUsb(action: (UsbDevice) -> Unit) {
        val device = usbManager.deviceList.values.firstOrNull {
            it.vendorId == DumlAdbEnabler.VENDOR_ID && it.productId == DumlAdbEnabler.PRODUCT_ID
        }
        if (device == null) {
            appendLog("未检测到 DJI Goggles 3（VID 2CA3 / PID 0020），请检查双头 Type-C 线与 OTG 开关。")
            return
        }
        if (usbManager.hasPermission(device)) {
            action(device)
        } else {
            pendingUsbAction = action
            val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
            val pi = PendingIntent.getBroadcast(this, 0, Intent(ACTION_USB_PERMISSION), flags)
            usbManager.requestPermission(device, pi)
        }
    }

    private fun runBg(statusText: String, block: () -> Unit) {
        tvStatus.text = statusText
        Thread {
            try {
                block()
            } catch (e: Exception) {
                G3SessionHolder.log("操作失败：${e.message}")
                runOnUiThread { tvStatus.text = "操作失败：${e.message}" }
            }
        }.apply { isDaemon = true; start() }
    }

    private fun appendLog(msg: String) {
        val ts = SimpleDateFormat("HH:mm:ss", Locale.CHINA).format(Date())
        tvLog.append("\n[$ts] $msg")
    }

    override fun onDestroy() {
        G3SessionHolder.removeLogListener(logListener)
        try { unregisterReceiver(usbReceiver) } catch (_: Exception) {}
        super.onDestroy()
    }
}
