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
const diagnosis = `set -eu
ss -ltn '( sport = :22 or sport = :80 or sport = :9443 )'
systemctl is-active nginx
nginx -t
if command -v iptables >/dev/null; then iptables -S INPUT; fi
if command -v nft >/dev/null; then nft list ruleset | grep -E 'hook input|dport 9443' || :; fi
openssl x509 -in ${certificateRoot}/fullchain.pem -noout -dates
curl -fsS --noproxy '*' --max-time 8 --resolve ${server}:9443:127.0.0.1 https://${server}:9443/ | grep -F '<title>G3 控制台</title>'
`;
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
config=$(mktemp "$base/nginx.XXXXXX")
cat > "$config" <<'G3_HTTP'
server {
    listen 127.0.0.1:18770;
    server_name localhost;
    root /var/www/g3-console/current;
    location / { try_files $uri $uri/ =404; }
    add_header X-Content-Type-Options nosniff always;
}
G3_HTTP
if test -s ${certificateRoot}/fullchain.pem && test -s ${certificateRoot}/privkey.pem; then
    cat >> "$config" <<'G3_HTTPS'
server {
    listen 9443 ssl;
    server_name ${server};
    ssl_certificate ${certificateRoot}/fullchain.pem;
    ssl_certificate_key ${certificateRoot}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    root /var/www/g3-console/current;
    location / { try_files $uri $uri/ =404; }
    add_header X-Content-Type-Options nosniff always;
}
G3_HTTPS
fi
if test -e "$available"; then cp -a "$available" "$config.previous"; fi
install -m 644 "$config" "$available"
ln -sfn "$available" "$enabled"
if ! nginx -t || ! systemctl reload nginx; then
    if test -e "$config.previous"; then
        install -m 644 "$config.previous" "$available"
    else
        unlink "$enabled"
    fi
    exit 1
fi
curl -fsS --noproxy '*' http://127.0.0.1:18770/ | grep -F '<title>G3 控制台</title>'
curl -fsS --noproxy '*' -o /dev/null http://127.0.0.1:18770/g3-console-source.zip
if test -s ${certificateRoot}/fullchain.pem; then
    openssl x509 -in ${certificateRoot}/fullchain.pem -noout -dates -ext subjectAltName
    curl -fsS --noproxy '*' --resolve ${server}:9443:127.0.0.1 https://${server}:9443/ | grep -F '<title>G3 控制台</title>'
else
    tail -n 12 /tmp/g3-console-cert-retry.log || :
fi
`;

function readPassword() {
  const input = process.stdin;
  if (!input.isTTY) throw new Error("Run in a terminal to enter the SSH password.");
  process.stderr.write("SSH password: ");
  input.setRawMode(true);
  input.resume();
  return new Promise((resolve, reject) => {
    let password = "";
    function receive(chunk) {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n" || char === "\u0003") {
          input.off("data", receive);
          input.setRawMode(false);
          input.pause();
          process.stderr.write("\n");
          if (char === "\u0003") reject(new Error("Canceled"));
          else resolve(password);
          break;
        }
        if (char === "\u007f" || char === "\b") password = password.slice(0, -1);
        else if (char >= " ") password += char;
      }
    }
    input.on("data", receive);
  });
}

function command(client, text, input) {
  return new Promise((resolve, reject) => {
    client.exec(text, (error, stream) => {
      if (error) return reject(error);
      stream.on("data", data => process.stdout.write(data));
      stream.stderr.on("data", data => process.stderr.write(data));
      stream.on("error", reject);
      stream.on("close", code => {
        if (code !== 0) reject(new Error(`Remote command exited with ${code}`));
        else resolve();
      });
      stream.end(input);
    });
  });
}

async function main() {
  if (!knownKeys.length) throw new Error("No saved host key");
  const password = await readPassword();
  for (let attempt = 1; attempt <= 4; attempt++) {
    const client = new Client();
    try {
      const ready = once(client, "ready");
      client.on("error", () => {});
      client.connect({
        host: server, username: "root", password, readyTimeout: 7500,
        keepaliveInterval: 3000, keepaliveCountMax: 3,
        hostVerifier: key => knownKeys.some(known => known.length === key.length && timingSafeEqual(known, key)),
      });
      await ready;
      console.log("SSH authenticated");
      if (process.argv.includes("--check")) {
        await command(client, diagnosis);
        return;
      }
      await command(client, `umask 077; cat > '${remoteArchive}'`, archive);
      await command(client, deployment);
      return;
    } catch (error) {
      console.error(`Attempt ${attempt}: ${error.message}`);
      if (attempt === 4 || error.level === "client-authentication" || /host key/i.test(error.message)) throw error;
    } finally { client.end(); }
  }
}

void main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
