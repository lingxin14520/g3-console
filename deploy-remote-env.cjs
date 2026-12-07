// Same deployment as deploy-remote.cjs, but the SSH password comes from the
// G3_SSH_PASSWORD environment variable so it can run non-interactively.
const { Client } = require("../.g3-deploy-tools/node_modules/ssh2");
const { readFileSync } = require("node:fs");
const { timingSafeEqual, createHash } = require("node:crypto");
const { once } = require("node:events");
const path = require("node:path");

const server = "198.104.100.203";
const archive = readFileSync(path.join(__dirname, "dist", "g3-console-deploy.tar.gz"));
const sha256 = createHash("sha256").update(archive).digest("hex");
const knownKeys = readFileSync(path.join(__dirname, "..", ".g3-deploy-known-hosts"), "utf8")
  .split(/\r?\n/)
  .map(line => line.trim().split(/\s+/))
  .filter(([hostname, , key]) => hostname === server && key)
  .map(([, , key]) => Buffer.from(key, "base64"));
const remoteArchive = `/tmp/g3-console-${sha256.slice(0, 12)}.tar.gz`;
const certificateRoot = "/etc/letsencrypt/live/g3-console-ip";

const deployment = `set -eu
base=/var/www/g3-console
archive=${remoteArchive}
release=${sha256.slice(0, 12)}
printf '%s  %s\\n' '${sha256}' "$archive" | sha256sum -c
install -d -m 755 "$base/releases/$release"
tar -xzf "$archive" -C "$base/releases/$release" --no-same-owner --no-same-permissions
test -s "$base/releases/$release/index.html"
test -s "$base/releases/$release/g3-console-source.zip"
ln -sfn "releases/$release" "$base/next"
mv -Tf "$base/next" "$base/current"
available=/etc/nginx/sites-available/g3-console
enabled=/etc/nginx/sites-enabled/g3-console
nginx -t
systemctl reload nginx
show() { grep -o 'index-[A-Za-z0-9_-]*\\.js' | head -1; }
echo "served asset: $(curl -fsS --noproxy '*' http://127.0.0.1:18770/ | show)"
curl -fsS --noproxy '*' http://127.0.0.1:18770/ | grep -q 'enable-adb' && echo 'button enable-adb: present'
curl -fsS --noproxy '*' http://127.0.0.1:18770/ | grep -q 'start-natartos' && echo 'button start-natartos: present'
if test -s ${certificateRoot}/fullchain.pem; then
  echo "served asset (9443): $(curl -fsS --noproxy '*' --resolve ${server}:9443:127.0.0.1 https://${server}:9443/ | show)"
fi
echo "deploy done"
`;

function command(client, text, input) {
  return new Promise((resolve, reject) => {
    client.exec(text, (error, stream) => {
      if (error) return reject(error);
      let out = "";
      stream.on("data", data => { out += data.toString("utf8"); process.stdout.write(data); });
      stream.stderr.on("data", data => process.stderr.write(data));
      stream.on("error", reject);
      stream.on("close", code => {
        if (code !== 0) reject(new Error(`Remote command exited with ${code}`));
        else resolve(out);
      });
      stream.end(input);
    });
  });
}

async function main() {
  const password = process.env.G3_SSH_PASSWORD;
  if (!password) throw new Error("Set G3_SSH_PASSWORD first.");
  if (!knownKeys.length) throw new Error("No saved host key in ../.g3-deploy-known-hosts");

  const client = new Client();
  const ready = once(client, "ready");
  client.on("error", () => {});
  client.connect({
    host: server, username: "root", password, readyTimeout: 20000,
    keepaliveInterval: 3000, keepaliveCountMax: 3,
    hostVerifier: key => knownKeys.some(known => known.length === key.length && timingSafeEqual(known, key)),
  });
  await ready;
  console.log("SSH authenticated; payload sha256 " + sha256.slice(0, 12));
  try {
    await command(client, `umask 077; cat > '${remoteArchive}'`, archive);
    await command(client, deployment);
  } finally { client.end(); }
}

void main().catch(error => { console.error(error.message); process.exitCode = 1; });
