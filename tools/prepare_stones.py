"""Runtime atlas kamenů vozovky ze čtyř dodaných atlasů 6 × 6. Originály jen čte.

Použití: python tools/prepare_stones.py <složka s originály> [náhled.png]
Vyžaduje numpy, scipy a Pillow. Zapisuje public/textures/road-stones.webp a src/stoneAtlas.json.

Kresba kamenů se nemění. Každá buňka se jen ořízne, oddělí maskou od pozadí, mřížky
a stínu a zmenší do společného atlasu 12 × 12 s průhledným okrajem.
 - čtverce a lichoběžníky: maska z dodané alfy (práh, protože alfa obsahuje opar i mřížku)
 - obdélníky a trojúhelníky: maska z jasu proti černému pozadí
Barva pod průhlednou částí je rozšířená z okraje kamene, aby při zmenšení neprosakovalo pozadí.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as nd

KINDS = ["square", "rectangular", "trapezoidal", "triangular"]
N, SIZE = 6, 2048
CELL = SIZE // (2 * N)  # 170 px
FIT = 130               # nejdelší strana kamene v runtime atlasu


def largest(m):
    lab, n = nd.label(m)
    return lab == 1 + np.argmax(nd.sum(m, lab, range(1, n + 1))) if n else m


def cell_mask(rgb, alpha):
    if alpha is not None:
        hard = nd.gaussian_filter(alpha.astype(float), 0.8) > 196
    else:
        hard = nd.gaussian_filter(rgb.max(2).astype(float), 0.8) > 44
        hard = nd.binary_closing(hard, iterations=4)
    hard[:5] = hard[-5:] = False
    hard[:, :5] = hard[:, -5:] = False  # čára mřížky
    hard = nd.binary_fill_holes(largest(nd.binary_opening(hard, iterations=2)))
    hard = nd.binary_erosion(hard, iterations=1)  # světlý lem oparu
    return np.clip(nd.gaussian_filter(hard.astype(float), 0.9), 0, 1)


def corners(m, kind):
    """Rohy lože v pixelech buňky, pořadí TL, TR, BR, BL (trojúhelník: vrchol, BR, BL)."""
    ys, xs = np.nonzero(m > 0.5)
    y0, y1 = np.percentile(ys, [0.4, 99.6])
    if kind in ("square", "rectangular"):
        x0, x1 = np.percentile(xs, [0.4, 99.6])
        return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
    h = y1 - y0
    rows = np.arange(int(y0 + 0.2 * h), int(y1 - 0.12 * h))
    left = np.array([np.nonzero(m[r] > 0.5)[0][0] for r in rows])
    right = np.array([np.nonzero(m[r] > 0.5)[0][-1] for r in rows])
    l, r = np.polyfit(rows, left, 1), np.polyfit(rows, right, 1)
    f = lambda k, y: float(np.polyval(k, y))
    if kind == "trapezoidal":
        return [[f(l, y0), y0], [f(r, y0), y0], [f(r, y1), y1], [f(l, y1), y1]]
    return [[(f(l, y0) + f(r, y0)) / 2, y0], [f(r, y1), y1], [f(l, y1), y1]]


def main(src, preview):
    out = np.zeros((SIZE, SIZE, 4), np.uint8)
    table = {"size": SIZE, "cell": CELL, "kinds": {}}
    for k, kind in enumerate(KINDS):
        path = next(p for p in sorted(src.iterdir()) if p.name.startswith(f"road-stones-{kind}"))
        img = np.asarray(Image.open(path))
        step = img.shape[0] / N
        cells, areas = [], []
        for j in range(N):
            for i in range(N):
                box = [round(i * step), round(j * step), round((i + 1) * step), round((j + 1) * step)]
                c = img[box[1]:box[3], box[0]:box[2]]
                rgb = c[..., :3]
                m = cell_mask(rgb, c[..., 3] if c.shape[2] == 4 else None)
                near = nd.distance_transform_edt(m < 0.97, return_distances=False, return_indices=True)
                col = rgb[near[0], near[1]]
                q = np.array(corners(m, kind))
                ext = np.ptp(q, axis=0)
                s = FIT / ext.max()
                mid = (q.max(0) + q.min(0)) / 2
                half = CELL / 2 / s
                crop = (mid[0] - half, mid[1] - half, mid[0] + half, mid[1] + half)
                # Barvu i masku vzorkuje stejná transformace; mimo buňku je maska nulová.
                tr = dict(size=(CELL, CELL), method=Image.Transform.EXTENT, data=crop, resample=Image.Resampling.BICUBIC)
                pad = 60
                big = Image.fromarray(np.pad(col, ((pad, pad), (pad, pad), (0, 0)), mode="edge"))
                bm = Image.fromarray(np.pad((m * 255).astype(np.uint8), pad))
                tr["data"] = tuple(v + pad for v in crop)
                if s < 0.95:  # vyhlazení před zmenšením
                    sig = 0.42 * (1 / s - 0.6)
                    big = Image.fromarray(np.stack([nd.gaussian_filter(np.asarray(big)[..., c2].astype(float), sig) for c2 in range(3)], -1).round().astype(np.uint8))
                    bm = Image.fromarray(nd.gaussian_filter(np.asarray(bm).astype(float), sig).round().astype(np.uint8))
                X, Y = (i + N * (k % 2)) * CELL, (j + N * (k // 2)) * CELL
                rc, ac = np.asarray(big.transform(**tr)), np.asarray(bm.transform(**tr))
                out[Y:Y + CELL, X:X + CELL, :3] = rc
                out[Y:Y + CELL, X:X + CELL, 3] = ac
                rq = (q - [crop[0], crop[1]]) * s + [X, Y]
                lin = (rc / 255.0) ** 2.2
                w = ac[..., None] / 255.0
                mean = (lin * w).sum((0, 1)) / w.sum()
                cells.append({"q": [[round(float(a), 1), round(float(b), 1)] for a, b in rq], "tone": [round(float(v), 4) for v in mean]})
                areas.append(float((ac > 127).mean()))
                edge = max(ac[:12].max(), ac[-12:].max(), ac[:, :12].max(), ac[:, -12:].max())
                assert edge < 8, (kind, i, j, "kámen zasahuje do okraje", edge)
        table["kinds"][kind] = cells
        e = np.array([np.ptp(np.array(c["q"]), axis=0) for c in cells])
        print(f"{path.name}: {img.shape}, buňka {step:.0f} px, kámen v atlasu {e.mean(0).round(1)} px, poměr stran {(e[:, 0] / e[:, 1]).mean():.2f}, plocha buňky {np.mean(areas):.2f}, tón {np.mean([c['tone'] for c in cells], 0).round(3)}")
    root = Path(__file__).resolve().parent.parent
    Image.fromarray(out).save(root / "public/textures/road-stones.webp", quality=93, alpha_quality=100, method=6, exact=True)
    (root / "src/stoneAtlas.json").write_text(json.dumps(table, separators=(",", ":")))
    print("atlas", (root / "public/textures/road-stones.webp").stat().st_size // 1024, "kB")
    if preview:
        a = out[..., 3:] / 255.0
        bg = np.array([200, 60, 160])
        Image.fromarray((out[..., :3] * a + bg * (1 - a)).astype(np.uint8)).save(preview)


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2] if len(sys.argv) > 2 else None)
