const {test} = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {once}=require("node:events");
const {receiver}=require("../desktop/lan-receiver.cjs");
test("pairing, encrypted frames, bounds and revocation",async t=>{
  const delivered=[], r=receiver(b=>delivered.push(b));r.server.listen(0,"127.0.0.1");await once(r.server,"listening");
  t.after(()=>{r.revoke();r.server.close();});
  const port=r.server.address().port,url="http://127.0.0.1:"+port+"/frame";
  const pair=new URL(r.urls(port)[0]),key=Buffer.from(pair.hash.slice(1),"hex");
  const jpg=Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDlKKKK80+cP//Z","base64");
  function seal(bytes,secret=key,ms=Date.now()){
    const iv=crypto.randomBytes(12), d=crypto.createCipheriv("aes-256-gcm",secret,iv);
    const stamp=Buffer.alloc(8);stamp.writeBigInt64BE(BigInt(ms));return Buffer.concat([iv,d.update(stamp),d.update(bytes),d.final(),d.getAuthTag()]);
  }
  const post=async(body,type="application/vnd.g3.frame")=>(await fetch(url,{method:"POST",body,headers:{"content-type":type}})).status;
  assert.equal(await post(jpg,"image/jpeg"),415);
  assert.equal(await post(seal(jpg,crypto.randomBytes(32))),401);
  const frame=seal(jpg);assert.equal(await post(frame),204);assert.deepEqual(delivered,[jpg]);
  assert.equal(await post(frame),403);assert.equal(await post(seal(jpg,key,Date.now()-120000)),403);
  assert.equal(await post(seal(Buffer.alloc(20))),422);assert.equal(await post(Buffer.alloc(16)),413);
  r.revoke();assert.equal(await post(seal(jpg)),404);assert.equal(delivered.length,1);
});
