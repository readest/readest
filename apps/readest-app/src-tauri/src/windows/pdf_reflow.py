import base64
from contextlib import redirect_stdout
import json
from pathlib import Path
import sys


VISUAL_TYPES = {"image", "table", "chart", "equation", "interline_equation", "code"}


def read_page(source, page):
    from docvortex.export import materialize_middle
    from mineru.parser import parse
    from mineru.render import render_structured_content

    result = parse(Path(source), tier="basic", ocr_mode="auto", page_range=f"{page}-{page}")
    if len(result.pages) != 1:
        raise ValueError("Expected exactly one PDF page")
    middle, assets = materialize_middle(result.middle_json)
    blocks = render_structured_content(middle)["pages"][0]["blocks"]
    content = []
    for block in blocks:
        kind = block["type"]
        if kind in {"header", "footer", "page_number"}:
            continue
        if kind in VISUAL_TYPES:
            image = assets.get(block.get("image_source"))
            if not image:
                # Keep the original page visible when the visual can't be
                # reproduced without accidentally losing part of the page.
                return []
            if image.startswith(b"\x89PNG\r\n\x1a\n"):
                mime = "image/png"
            elif image.startswith(b"\xff\xd8"):
                mime = "image/jpeg"
            else:
                return []
            caption = "\n".join(
                item["content"].strip()
                for key in ("captions", "footnotes")
                for item in block.get(key, [])
                if isinstance(item.get("content"), str) and item["content"].strip()
            )
            content.append({
                "kind": "picture",
                "src": f"data:{mime};base64,{base64.b64encode(image).decode('ascii')}",
                "caption": caption,
            })
        elif isinstance(text := block.get("content"), str) and text.strip():
            kind = (
                "heading" if kind in {"doc_title", "paragraph_title"}
                else "footnote" if kind == "page_footnote"
                else "text"
            )
            content.append({"kind": kind, "text": text.strip()})
    return content


def main():
    output = sys.stdout
    for line in sys.stdin:
        try:
            source, page = json.loads(line)
            with redirect_stdout(sys.stderr):
                result = read_page(source, page)
        except Exception:
            result = None
        output.write(json.dumps(result, ensure_ascii=False) + "\n")
        output.flush()


if __name__ == "__main__":
    main()
