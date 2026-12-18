# 生成插件图标：蓝色圆角方块上一个白色「运」字，和中控台左上角一致。
# 用法：python3 scripts/make-icons.py
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent.parent / "extension" / "icons"
FONT = "/System/Library/Fonts/STHeiti Medium.ttc"
BIG = 512

img = Image.new("RGBA", (BIG, BIG), (0, 0, 0, 0))
grad = Image.new("RGBA", (BIG, BIG))
top, bottom = (14, 165, 233), (37, 99, 235)  # 天蓝 → 蓝
for y in range(BIG):
    t = y / (BIG - 1)
    color = tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,)
    ImageDraw.Draw(grad).line([(0, y), (BIG, y)], fill=color)
mask = Image.new("L", (BIG, BIG), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, BIG - 1, BIG - 1], radius=BIG * 0.22, fill=255)
img.paste(grad, (0, 0), mask)

draw = ImageDraw.Draw(img)
font = ImageFont.truetype(FONT, round(BIG * 0.62))
box = draw.textbbox((0, 0), "运", font=font)
x = (BIG - (box[2] - box[0])) / 2 - box[0]
y = (BIG - (box[3] - box[1])) / 2 - box[1]
draw.text((x, y), "运", font=font, fill=(255, 255, 255, 255))

for size in (16, 32, 48, 128):
    img.resize((size, size), Image.LANCZOS).save(OUT / f"icon-{size}.png")
print("ok", OUT)
