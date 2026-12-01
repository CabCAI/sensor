# -*- coding: utf-8 -*-
"""生成 PWA 图标（192 / 512）：深色圆角底 + 蓝色环 + 下落箭头。"""
import os
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")
os.makedirs(OUT, exist_ok=True)


def make(size):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = int(size * 0.22)
    # 底：从上到下的深蓝渐变
    for y in range(size):
        t = y / max(1, size - 1)
        c = (int(10 + 12 * t), int(16 + 22 * t), int(24 + 34 * t), 255)
        d.rectangle([0, y, size, y + 1], fill=c)
    # 圆角遮罩
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=255)
    base = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    base.paste(img, (0, 0), mask)
    d = ImageDraw.Draw(base)

    cx, cy = size / 2, size * 0.42
    ring_r = size * 0.26
    w = max(2, int(size * 0.035))
    d.ellipse([cx - ring_r, cy - ring_r, cx + ring_r, cy + ring_r], outline=(77, 163, 255, 255), width=w)

    # 下落箭头（竖直）
    ah = size * 0.30
    aw = size * 0.11
    top = cy - ah * 0.55
    stem_w = max(3, int(size * 0.035))
    d.rectangle([cx - stem_w / 2, top, cx + stem_w / 2, top + ah * 0.55], fill=(233, 239, 247, 255))
    d.polygon([(cx - aw, top + ah * 0.5), (cx + aw, top + ah * 0.5), (cx, top + ah)], fill=(233, 239, 247, 255))

    # 底部三条"震动"线
    lw = max(2, int(size * 0.028))
    for i, frac in enumerate((0.30, 0.22, 0.30)):
        y = size * (0.80 + i * 0.055)
        half = size * frac / 2
        col = (52, 211, 153, 255) if i != 1 else (45, 212, 191, 255)
        d.line([cx - half, y, cx + half, y], fill=col, width=lw)

    base.save(os.path.join(OUT, "icon-%d.png" % size))
    print("icon-%d.png" % size)


for s in (192, 512):
    make(s)
