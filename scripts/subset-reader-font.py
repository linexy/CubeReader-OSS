"""Bundle a licensed local font as content-addressed WOFF2 subsets (fonttools[woff] 4.60.2)."""
import argparse
import hashlib
import io
import json
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("font", type=Path)
parser.add_argument("--id", required=True)
parser.add_argument("--family", required=True)
parser.add_argument("--source", required=True)
parser.add_argument("--license", required=True)
parser.add_argument("--output", required=True, type=Path)
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
destination = root / "apps/web/public/assets/fonts"
source_bytes = args.font.read_bytes()
original = TTFont(io.BytesIO(source_bytes))
codepoints = sorted(original.getBestCmap())
files = []
covered = set()
for start in range(0, len(codepoints), 2048):
    points = codepoints[start:start + 2048]
    font = TTFont(io.BytesIO(source_bytes), recalcTimestamp=False)
    options = subset.Options()
    options.flavor = "woff2"
    options.name_IDs = ["*"]
    options.name_legacy = True
    options.name_languages = ["*"]
    options.recalc_timestamp = False
    subsetter = subset.Subsetter(options=options)
    subsetter.populate(unicodes=points)
    subsetter.subset(font)
    # Derived subsets get an application-specific name; original copyright/license stay intact.
    for name in font["name"].names:
        if name.nameID in (1, 3, 4, 6, 16):
            value = args.family.replace(" ", "") if name.nameID == 6 else args.family
            name.string = value.encode(name.getEncoding())
    font.flavor = "woff2"
    buffer = io.BytesIO()
    font.save(buffer)
    data = buffer.getvalue()
    if len(data) >= 3 * 1024 * 1024:
        raise ValueError("Subset exceeds the precache size limit")
    actual = set(TTFont(io.BytesIO(data)).getBestCmap())
    if actual != set(points):
        raise ValueError("Subset lost or added codepoints")
    covered.update(actual)
    digest = hashlib.sha256(data).hexdigest()
    (destination / f"{digest}.woff2").write_bytes(data)
    files.append({"url": f"/assets/fonts/{digest}.woff2", "sha256": digest,
                  "bytes": len(data), "unicodeRange": f"U+{points[0]:X}-{points[-1]:X}"})
    print(f"{args.id}: {len(files)} subsets", flush=True)
if covered != set(codepoints):
    raise ValueError("Incomplete character coverage")
metadata = {"id": args.id, "family": args.family, "source": args.source,
            "sourceSha256": hashlib.sha256(source_bytes).hexdigest(),
            "license": args.license, "codepoints": len(codepoints), "files": files}
args.output.write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n")
print(json.dumps({"id": args.id, "codepoints": len(covered), "subsets": len(files),
                  "bytes": sum(file["bytes"] for file in files)}), flush=True)
