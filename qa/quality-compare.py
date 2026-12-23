"""Optional P40 contact sheet: python3 qa/quality-compare.py (requires Pillow)."""
import json
from pathlib import Path
from PIL import Image, ImageDraw, ImageStat

folder = Path(__file__).resolve().parents[1] / 'shots/p40-quality'
profiles = ['desktop', 'mobile']
left, right = [json.loads((folder / f'{p}.json').read_text())['views'] for p in profiles]
if left != right:
    raise ValueError('Camera or weather mismatch')
sheet = Image.new('RGB', (1000, 250 * len(left)))
draw = ImageDraw.Draw(sheet)
for row, view in enumerate(left):
    name = view['name']
    values = []
    for col, profile in enumerate(profiles):
        with Image.open(folder / f'{profile}-{name}.png') as image:
            near = image.convert('L').resize((400, 200)).crop((0, 110, 400, 200))
            values.append(round(ImageStat.Stat(near).mean[0]))
            x, y = col * 500, row * 250
            sheet.paste(image.resize((500, 250)), (x, y))
            draw.text((x + 7, y + 7), f'{name} / {profile}', stroke_width=1, stroke_fill='black')
    print(name, *values)
sheet.save(folder / 'compare.jpg', quality=93)
sheet.thumbnail((640, 1280))
sheet.save(folder / 'preview.jpg', quality=90)
