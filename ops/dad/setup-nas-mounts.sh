#!/usr/bin/env bash
set -euo pipefail

NAS_IP="192.168.1.201"
BEGIN_MARKER="# BEGIN dad-media NAS mounts"
END_MARKER="# END dad-media NAS mounts"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run this script with sudo: sudo $0" >&2
  exit 1
fi

if ! /usr/sbin/showmount -e "${NAS_IP}" | grep -q '/shares/media'; then
  echo "The NAS is reachable, but /shares/media is not exported over NFS." >&2
  exit 1
fi

install -d -m 0755 /mnt/media /mnt/immich /mnt/backups

declare -A EXPORTS=(
  [/mnt/media]="/shares/media"
  [/mnt/immich]="/shares/immich"
  [/mnt/backups]="/shares/backups"
)

mounted_now=()
for mount_point in /mnt/media /mnt/immich /mnt/backups; do
  export_path="${EXPORTS[$mount_point]}"
  expected_source="${NAS_IP}:${export_path}"

  if mountpoint -q "${mount_point}"; then
    current_source="$(findmnt -n -o SOURCE --target "${mount_point}")"
    if [[ "${current_source}" != "${expected_source}" ]]; then
      echo "${mount_point} is already mounted from ${current_source}; expected ${expected_source}." >&2
      exit 1
    fi
  else
    mount -t nfs -o vers=3,proto=tcp,rw,hard,timeo=600,retrans=2 \
      "${expected_source}" "${mount_point}"
    mounted_now+=("${mount_point}")
  fi

  test_file="${mount_point}/.dad-media-write-test"
  if ! runuser -u von -- touch "${test_file}"; then
    echo "User von cannot write to ${mount_point}. No permanent configuration was installed." >&2
    exit 1
  fi
  runuser -u von -- rm -f "${test_file}"
done

runuser -u von -- mkdir -p \
  /mnt/media/Downloads/Torrents/complete \
  /mnt/media/Downloads/Torrents/incomplete

backup="/etc/fstab.before-dad-nas.$(date +%Y%m%d-%H%M%S)"
cp -a /etc/fstab "${backup}"

temporary_fstab="$(mktemp /etc/fstab.dad-media.XXXXXX)"
awk -v begin="${BEGIN_MARKER}" -v end="${END_MARKER}" '
  $0 == begin { skip = 1; next }
  $0 == end { skip = 0; next }
  !skip { print }
' /etc/fstab > "${temporary_fstab}"

cat >> "${temporary_fstab}" <<EOF
${BEGIN_MARKER}
${NAS_IP}:/shares/media /mnt/media nfs vers=3,proto=tcp,rw,hard,timeo=600,retrans=2,_netdev,nofail,x-systemd.automount,noatime 0 0
${NAS_IP}:/shares/immich /mnt/immich nfs vers=3,proto=tcp,rw,hard,timeo=600,retrans=2,_netdev,nofail,x-systemd.automount,noatime 0 0
${NAS_IP}:/shares/backups /mnt/backups nfs vers=3,proto=tcp,rw,hard,timeo=600,retrans=2,_netdev,nofail,x-systemd.automount,noatime 0 0
${END_MARKER}
EOF

chmod --reference=/etc/fstab "${temporary_fstab}"
chown --reference=/etc/fstab "${temporary_fstab}"
mv "${temporary_fstab}" /etc/fstab
systemctl daemon-reload

echo
echo "NAS mounts verified and added to /etc/fstab."
echo "Backup: ${backup}"
for mount_point in /mnt/media /mnt/immich /mnt/backups; do
  findmnt --target "${mount_point}"
done
