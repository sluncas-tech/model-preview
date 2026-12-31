"""Odvozené runtime kopie textur. Originály jen čte.

Použití: python tools/prepare_textures.py <složka s originály> [public/textures]
Vyžaduje numpy, scipy a Pillow.

Postup pro každou texturu (výpočty v lineárním světle):
1. Vyrovnání nízkých frekvencí (toroidní Gauss). Potlačí skvrny, které by se
   při dlaždicování opakovaly v pravidelném rastru. Kresbu kamenů nemění.
2. Srovnání okrajů: vyhlazený rozdíl protilehlých hran se rozpustí do pásu
   podél okraje. Pixely se neposouvají, proporce kamenů zůstávají.
3. Jen omítka: pás s mechem u spodní hrany se překryje obsahem z poloviny téže
   dlaždice přes nepravidelnou masku. Dlažby se takto neupravují, rozbily by se spáry.
4. Převzorkování na 1024 px s cyklickým přesahem, aby mipmapy vycházely beze zbytku.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, gaussian_filter1d

SIZE = 1024
# sigma vyrovnání v podílu dlaždice, síla vyrovnání, šířka pásu u okraje
SPEC = {
    "road-cobblestone-01": dict(sigma=0.16, flatten=0.6, band=0.06),
    "sidewalk-stone-01": dict(sigma=0.20, flatten=0.6, band=0.04),
    "wall-plaster-01": dict(sigma=0.09, flatten=0.8, band=0.12, heal=0.17),
}


def to_linear(s):
    return np.where(s <= 0.04045, s / 12.92, ((s + 0.055) / 1.055) ** 2.4)


def to_srgb(l):
    l = np.clip(l, 0, 1)
    return np.where(l <= 0.0031308, l * 12.92, 1.055 * l ** (1 / 2.4) - 0.055)


def seam(a):
    """Rozdíl protilehlých hran a běžný rozdíl sousedů (0–255), osy X a Y; navíc jen nízké frekvence."""
    out = {}
    for name, ax in (("x", 1), ("y", 0)):
        first, last = np.take(a, 0, ax), np.take(a, -1, ax)
        d = np.abs(np.diff(a, axis=ax)).mean(axis=(1 - ax, 2))
        w = a.shape[0] // 40
        near = np.take(a, range(w), ax).mean(ax) - np.take(a, range(-w, 0), ax).mean(ax)
        out[name] = dict(hrana=round(float(np.abs(first - last).mean()), 2), sousede=round(float(d.mean()), 2),
                         sousede_max=round(float(d.max()), 2),
                         tonovy_skok=round(float(np.abs(gaussian_filter1d(near, w, axis=0, mode="wrap")).mean()), 2))
    return out


def fix_edges(a, band):
    for ax in (1, 0):
        n = a.shape[ax]
        w = int(n * band)
        k = max(2, n // 100)
        near = np.take(a, range(k), ax).mean(ax) - np.take(a, range(-k, 0), ax).mean(ax)
        step = gaussian_filter1d(near, n / 60, axis=0, mode="wrap")
        t = np.arange(n)
        fall = 0.5 * (1 + np.cos(np.pi * np.clip(t / w, 0, 1)))
        ramp = -0.5 * fall + 0.5 * fall[::-1]
        a = a + (step[:, None] * ramp[None, :, None] if ax == 1 else step[None] * ramp[:, None, None])
    return a


def heal_rows(a, share):
    n = a.shape[0]
    other = np.roll(a, (n // 2, n // 3), (0, 1))
    noise = gaussian_filter(np.random.default_rng(3).standard_normal((n, n)), n / 45, mode="wrap")
    noise /= np.abs(noise).max()
    t = np.arange(n) / n
    edge = np.minimum(t * 1.8, 1 - t)[:, None]  # nahoře stačí užší pás
    m = np.clip((share * (1 + 0.55 * noise) - edge) / (share * 0.25) + 0.5, 0, 1)
    m = (m * m * (3 - 2 * m))[..., None]
    return a * (1 - m) + other * m


def main(src, dst):
    dst.mkdir(parents=True, exist_ok=True)
    report = {}
    for name, o in SPEC.items():
        path = next(p for p in sorted(src.iterdir()) if p.name.startswith(name))
        img = np.asarray(Image.open(path).convert("RGB")).astype(np.float64)
        n = img.shape[0]
        lin = to_linear(img / 255)
        low = np.stack([gaussian_filter(lin[..., c], n * o["sigma"], mode="wrap") for c in range(3)], -1)
        lin = lin * (lin.mean((0, 1)) / low) ** o["flatten"]
        lin = fix_edges(np.clip(lin, 1e-4, 1), o["band"])
        if o.get("heal"):
            lin = heal_rows(lin, o["heal"])
        pad = 64
        s = (to_srgb(lin) * 255).round().astype(np.uint8)
        wrapped = Image.fromarray(np.pad(s, ((pad, pad), (pad, pad), (0, 0)), mode="wrap"))
        out = wrapped.resize((SIZE, SIZE), Image.LANCZOS, box=(pad, pad, pad + n, pad + n))
        file = dst / f"{name}.webp"
        out.save(file, quality=92, method=6)
        final = np.asarray(Image.open(file).convert("RGB")).astype(np.float64)
        report[name] = dict(zdroj=path.name, rozmer=list(img.shape[1::-1]), pred=seam(img), po=seam(final),
                            prumer_linearni=[round(float(v), 4) for v in to_linear(final / 255).mean((0, 1))],
                            kB=file.stat().st_size // 1024)
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2] if len(sys.argv) > 2 else "public/textures"))
