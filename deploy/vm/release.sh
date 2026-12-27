#!/usr/bin/env bash
# Install root-owned in /usr/local/sbin. Forced SSH command accepts SHA + digest and archive on stdin.
set -euo pipefail
export PATH=/usr/local/bin:/usr/sbin:/usr/bin:/bin
umask 027
cd /srv/zhixu
exec 9>/run/lock/zhixu-release.lock
flock -w 30 9
old=$(readlink -f app)
test -s "$old/server.js"
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
if [[ ${1:-} == --rollback ]]; then
  # Local admin only. The SSH sudo rule accepts no arguments.
  target=$(readlink -f previous)
  [[ $target == /srv/zhixu/releases/* || $target == /srv/zhixu/legacy-* ]]
else
  read -rt 30 -n 110 sha digest
  [[ $sha =~ ^[a-f0-9]{40}$ && $digest =~ ^[a-f0-9]{64}$ ]]
  timeout 600 head -c 536870913 >"$archive"
  test "$(stat -c%s "$archive")" -le 536870912
  echo "$digest  $archive" | sha256sum --check --status
  echo "Received $sha (checksum OK)"
  target=$(mktemp -d "/srv/zhixu/releases/$sha.XXXXXXXX")
  chown zhixu-deploy:zhixu "$target"
  chmod 750 "$target"
  zstd -dc "$archive" | (cd "$target" && runuser -u zhixu-deploy -- tar --no-same-owner --no-same-permissions -xf -)
  # Reject links escaping the artifact, special files and state supplied by the archive.
  python3 -I - "$target" <<'PY'
import pathlib, sys
root = pathlib.Path(sys.argv[1])
for entry in root.rglob('*'):
    if entry.is_symlink():
        if not entry.resolve().is_relative_to(root):
            sys.exit('invalid archive link')
    elif not (entry.is_file() or entry.is_dir()):
        sys.exit('invalid archive member')
for name in ['data', '.next/cache']:
    path = root / name
    if path.exists() or path.is_symlink():
        sys.exit('unexpected state directory')
PY
  chown -hR root:zhixu "$target"
  chmod -R u=rwX,g=rX,o= "$target"
  ln -s /srv/zhixu/data "$target/data"
  install -d -m 750 -o zhixu -g zhixu "$target/.next/cache"
fi
for f in server.js .next/BUILD_ID saas-generation-worker.mjs; do
  runuser -u zhixu -- test -s "$target/$f"
done
# Do not interrupt long-running lessons. Stop polling first when the queue is idle.
idle() {
  [[ $(runuser -u postgres -- psql -XAt -v ON_ERROR_STOP=1 -d zhixu_test -c "SELECT count(*) FROM saas_generation_jobs WHERE status='running'") == 0 ]]
}
for i in {1..30}; do idle && break; sleep 10; done
idle || { echo 'Busy generation worker, retry later'; exit 1; }
/usr/local/sbin/zhixu-backup
echo "Backup ready"
if [[ ! -L app ]]; then old="/srv/zhixu/legacy-$(date +%s)"; fi
link() {
  ln -s "$1" ".$2-$$"
  mv -Tf ".$2-$$" "$2"
}
start_and_check() {
  systemctl start zhixu &&
  curl --max-time 10 --retry 8 --retry-delay 1 --retry-connrefused -fsS http://127.0.0.1:3000/login -o /dev/null &&
    /usr/local/sbin/zhixu-smoke &&
    systemctl start zhixu-worker &&
    sleep 2 &&
    systemctl is-active --quiet zhixu && systemctl is-active --quiet zhixu-worker
}
recover() {
  trap - ERR HUP INT TERM
  echo "Release failed, restoring previous services" >&2
  if [[ -d $old && -L app ]] || [[ ! -e app ]]; then link "$old" app; fi
  systemctl stop zhixu-worker zhixu
  start_and_check || echo 'Rollback requires operator attention' >&2
  exit 1
}
trap recover ERR HUP INT TERM
systemctl stop zhixu-worker
idle
systemctl stop zhixu
if [[ ! -L app ]]; then mv app "$old"; fi
link "$target" app
start_and_check || recover
link "$old" previous
trap - ERR HUP INT TERM
echo "Active $(basename "$target")"
# Keep five recent directories plus any older active/rollback versions.
find releases -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' | sort -rn | tail -n +6 |
  while read -r _ dir; do
    if [[ /srv/zhixu/$dir != "$old" && /srv/zhixu/$dir != "$target" ]]; then rm -rf -- "$dir"; fi
  done
