"""브라우저에 저장 프로그램을 알리는 등록 파일을 만든다. 쓰는 법: registration.py <manifest.json> <프로그램 경로>"""

import base64
import hashlib
import json
import sys

STORE_EXTENSION_ID = "jajolmnfedelellkngkadkmcahajcgin"

manifest, program = sys.argv[1:]
with open(manifest, encoding="utf-8") as file:
    key = base64.b64decode(json.load(file)["key"])
extension = "".join(chr(ord("a") + int(digit, 16)) for digit in hashlib.sha256(key).hexdigest()[:32])
print(json.dumps({
    "name": "otp_extension",
    "description": "Codetap storage helper",
    "path": program,
    "type": "stdio",
    "allowed_origins": [
        f"chrome-extension://{extension_id}/"
        for extension_id in dict.fromkeys((extension, STORE_EXTENSION_ID))
    ],
}, indent=2))
