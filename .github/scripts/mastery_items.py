"""Save a copy of the Mastery Sports store list (browsers on other sites cannot read it)."""
import json, sys, urllib.request

URL = "https://www.masterysports.com/store?format=json"
items, offset = [], 0
for _ in range(20):
    u = URL + (f"&offset={offset}" if offset else "")
    req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0"})
    data = json.load(urllib.request.urlopen(req, timeout=30))
    for it in data.get("items", []):
        items.append({
            "title": it.get("title"), "fullUrl": it.get("fullUrl"), "urlId": it.get("urlId"),
            "assetUrl": it.get("assetUrl"),
            "items": [{"assetUrl": x.get("assetUrl")} for x in (it.get("items") or [])[:1]],
            "variants": [{k: v.get(k) for k in ("unlimited", "qtyInStock", "onSale", "priceMoney", "salePriceMoney")}
                         for v in it.get("variants") or []],
        })
    page = data.get("pagination") or {}
    if not page.get("nextPage"):
        break
    offset = page.get("nextPageOffset")
if len(items) < 3:
    sys.exit("too few items; keeping the last copy")
with open(sys.argv[1], "w", encoding="utf-8") as f:
    json.dump({"items": items}, f, separators=(",", ":"))
print(len(items), "items")
