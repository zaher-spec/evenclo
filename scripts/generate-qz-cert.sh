#!/usr/bin/env bash
# Generate evenclo's self-signed QZ signing pair (run ONCE, keep the key safe).
# Output: qz-private-key.pem (→ env QZ_PRIVATE_KEY, e.g. via Secret Manager)
#         qz-certificate.pem (→ env QZ_CERTIFICATE; public, served to kiosks)
set -euo pipefail
openssl req -x509 -newkey rsa:2048 -keyout qz-private-key.pem -out qz-certificate.pem \
  -days 3650 -nodes -subj "/C=EG/O=evenclo/CN=evenclo badge printing"
echo "Done. Set QZ_PRIVATE_KEY and QZ_CERTIFICATE from these files (Secret Manager recommended)."
