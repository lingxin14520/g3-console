// LAN protocol v2. A pairing link is handed to the sender outside the network.
const http = require("node:http");
const os = require("node:os");
const crypto = require("node:crypto");
const LIMIT = 2 * 1024 * 1024 + 36;
function jpeg(j) {
  if(j.length<10 || j.readUInt16BE(0)!==0xffd8 || j.readUInt16BE(j.length-2)!==0xffd9) return false;
  for(let i=2;i+4<j.length;) {
    if(j[i++]!==255) return false;
    while(j[i]===255)i++;
    const marker=j[i++];
    if(i+2>j.length || marker===0xda || marker===0xd9) return false;
    const n=j.readUInt16BE(i); if(n<2||n>j.length-i)return false;
    if([0xc0,0xc1,0xc2].includes(marker)){
      if(n<8 || j[i+2]!==8) return false;
      const h=j.readUInt16BE(i+3),w=j.readUInt16BE(i+5);
      return h>0&&w>0&&w<=4096&&h<=4096&&w*h<=9000000;
    }
    i+=n;
  } return false;
}
function receiver(onFrame) {
  const key=crypto.randomBytes(32), recent=new Map(); let active=true,busy=0,count=0,epoch=0;
  const server=http.createServer({requestTimeout:4000,headersTimeout:4000,maxHeaderSize:4096},(req,res)=>{
    const end=(status)=>{res.writeHead(status,{"Cache-Control":"no-store",Connection:"close"});res.end();};
    if(!active||req.method!=="POST"||req.url!=="/frame")return end(404);
    if(req.headers.origin)return end(403);
    if(req.headers["content-type"]!=="application/vnd.g3.frame")return end(415);
    const length=Number(req.headers["content-length"]);
    if(!Number.isSafeInteger(length)||length<40||length>LIMIT)return end(413);
    const now=Date.now();if(now-epoch>=1000){epoch=now;count=0;}
    if(busy>=4 || ++count>80)return end(429);
    busy++;let size=0;const chunks=[];req.once("close",()=>busy--);
    const timer=setTimeout(()=>req.destroy(),4000);req.once("close",()=>clearTimeout(timer));
    req.on("error",()=>{});
    req.on("data",b=>{size+=b.length;if(size>length){req.destroy();return;}chunks.push(b);});
    req.on("end",()=>{
      if(!active||size!==length)return end(400);
      const b=Buffer.concat(chunks), iv=b.subarray(0,12), tag=b.subarray(-16);let plain;
      try { const d=crypto.createDecipheriv("aes-256-gcm",key,iv);d.setAuthTag(tag);
        plain=Buffer.concat([d.update(b.subarray(12,-16)),d.final()]); } catch {return end(401);}
      const time=Number(plain.readBigInt64BE()), now=Date.now(),id=iv.toString("hex");
      if(!Number.isSafeInteger(time)||Math.abs(time-now)>30000||recent.has(id))return end(403);
      for(const [k,t] of recent){if(t<now-30000)recent.delete(k);}
      if(recent.size>=8192)return end(429);
      const data=plain.subarray(8);if(!jpeg(data))return end(422);
      recent.set(id,Math.max(now,time));onFrame(data,"image/jpeg");end(204);
    });
  });
  server.maxConnections=12;server.keepAliveTimeout=1000;server.setTimeout(4000,s=>s.destroy());
  return {server,urls(port){const ips=Object.values(os.networkInterfaces()).flat().filter(n=>n?.family==="IPv4"&&!n.internal).map(n=>n.address);
    return (ips.length?ips:["127.0.0.1"]).map(ip=>`g3pair://${ip}:${port}/#${key.toString("hex")}`);},
    revoke(){active=false;key.fill(0);recent.clear();server.closeAllConnections();}};
}
module.exports={receiver};
