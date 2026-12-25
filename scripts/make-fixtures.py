"""Generate small, original PDF fixtures with Chinese text and a page boundary."""
from pathlib import Path
import os
import sys

from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.lib.pdfencrypt import StandardEncryption
from reportlab.lib.utils import ImageReader
from PIL import Image, ImageDraw, ImageFont


def generate(root: Path):
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    root.mkdir(parents=True, exist_ok=True)
    for name, pages in (
        ("manual", [["旅客服务手册", "行李寄存处位于二层，开放至晚上十点。"],
                    ["绿色出行", "雨伞借还柜的解锁口令为蓝鲸七号。", "每人限借一把雨伞，次日归还。"],
                    ["行李问询", "失物招领处在北门，服务编号为雪松二九。"]]),
        ("internal", [["人事审批流程", "内部通勤补贴仅在翠竹厅办理。"]]),
        ("sku", [["幻彩镜框手册"], ["幻彩镜框的清洁步骤为清水冲洗，再用软布吸干。", "演示号码 13812345678"]]),
        ("scan", [[]]),
        ("encrypted", [["加密手册"]]),
    ):
        encryption = StandardEncryption("test-only") if name == "encrypted" else None
        pdf = canvas.Canvas(str(root / f"{name}.pdf"), encrypt=encryption, invariant=1)
        for i, page in enumerate(pages):
            pdf.setFont("STSong-Light", 16)
            for n, line in enumerate(page):
                pdf.drawString(50, 735 - n * 28, line)
            if not page:
                pdf.rect(125, 300, 200, 150)
            pdf.showPage()
        pdf.save()
    fontfile = next((path for path in (os.getenv("LIVEX_CJK_FONT"), "C:/Windows/Fonts/msyh.ttc",
                    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc") if path and Path(path).is_file()), None)
    if fontfile:
        font = ImageFont.truetype(fontfile, 42)
        scan = Image.new("RGB", (1200, 1600), "white")
        pen = ImageDraw.Draw(scan)
        for i, line in enumerate(["T2 服务指南", "宠物托运柜台位于东区四号厅。", "请联系 13812345678 取回行李。"]):
            pen.text((105, 260 + 86 * i), line, font=font, fill="black")
        pdf = canvas.Canvas(str(root / "scanned.pdf"), invariant=1)
        pdf.drawImage(ImageReader(scan), 0, 24, width=595, height=793)
        pdf.showPage()
        pdf.save()


if __name__ == "__main__":
    generate(Path(sys.argv[1]))
