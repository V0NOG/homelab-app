#!/usr/bin/env bash
# Run on each Pi. No writes, remote logins, package installs or service restarts.
set -eu
export LC_ALL=C
iface=${IFACE:-eth0}
date -u
uname -m
free -m
if [ -r /sys/class/net/"$iface"/speed ]; then
  printf 'Link Mbps: '; cat /sys/class/net/"$iface"/speed || true
  cat /sys/class/net/"$iface"/duplex || true
  ip -s link show "$iface" | grep -A1 -E 'RX:|TX:' || true
fi
if command -v vcgencmd >/dev/null; then vcgencmd get_throttled || true; vcgencmd measure_temp || true; fi
if command -v docker >/dev/null; then docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}} {{.BlockIO}}' || true; fi
if command -v vmstat >/dev/null; then vmstat 1 4; fi
for kind in cpu memory io; do
  if [ -r /proc/pressure/"$kind" ]; then echo "$kind"; cat /proc/pressure/"$kind"; fi
done
if [ "$#" -eq 0 ]; then exit 0; fi
# Optional PiMedia-only read test. File must already be on the mounted NFS share.
python3 - "$1" <<'PY'
import os,stat,subprocess,sys,time
path=os.path.realpath(sys.argv[1])
if not path.startswith('/mnt/media/') or not stat.S_ISREG(os.stat(path).st_mode):
    sys.exit('Expected an existing regular media file under /mnt/media')
fs=subprocess.check_output(['findmnt','-n','-o','FSTYPE','-T',path],text=True).strip()
if fs not in ('nfs','nfs4'):
    sys.exit('Expected NFS. Refusing to time local fallback storage.')
with open(path,'rb') as f:
    for run in (1,2):
        f.seek(0)
        start=time.monotonic()
        count=0
        while count<1024**3:
            chunk=f.read(1024**2)
            if not chunk: break
            count+=len(chunk)
        elapsed=time.monotonic()-start
        print('pass %d: %.1f MiB, %.1f Mbps (cache possible)'%(run,count/2**20,count*8/elapsed/1e6))
        if count<1024**3: print('Short sample. Prefer a file >=1 GiB.')
PY
