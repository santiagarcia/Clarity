"""Put the sha256 of the single inline script into the CSP meta of concept.html."""
import base64, hashlib, re, sys
from pathlib import Path
p = Path(sys.argv[1])
s = p.read_text(encoding="utf-8")
m = re.search(r"<script>(.*?)</script>", s, re.S)
h = "sha256-" + base64.b64encode(hashlib.sha256(m.group(1).encode("utf-8")).digest()).decode()
s2 = re.sub(r"script-src '[^']*'", f"script-src '{h}'", s, count=1)
p.write_text(s2, encoding="utf-8", newline="\n")
print(h)
