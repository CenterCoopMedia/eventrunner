#!/usr/bin/env bash
# Installs Playwright's WebKit system packages, reusing the .deb files in
# ~/apt-debs (saved on main by .github/workflows/ci-caches.yml). apt checks a
# file already in its archive directory by size only, so this first deletes
# every cached file whose SHA-256 is not in apt's signed package index. apt
# downloads what is missing, and it checks those hashes itself.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

debs="$HOME/apt-debs"
mkdir -p "$debs/partial"

# The Google Chrome package index on the runner can be out of sync.
sudo rm -f /etc/apt/sources.list.d/*google*

# Upgrade "false" keeps packages the runner image already has.
sudo tee /etc/apt/apt.conf.d/99ci-debs >/dev/null <<EOF
Dir::Cache::archives "$debs";
APT::Keep-Downloaded-Packages "true";
APT::Get::Upgrade "false";
EOF
sudo apt-get update

index="$(mktemp)"
apt-cache dumpavail | sed -n 's/^SHA256: //p' | sort -u > "$index"
kept=0
dropped=0
for deb in "$debs"/*.deb; do
  [ -e "$deb" ] || continue
  if grep -qxF "$(sha256sum "$deb" | cut -d' ' -f1)" "$index"; then
    kept=$((kept + 1))
  else
    rm -- "$deb"
    dropped=$((dropped + 1))
  fi
done
echo "cached packages: $kept kept, $dropped not in the signed index"

npx playwright install-deps webkit
