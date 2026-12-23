/** Small A4 PDF writer shared by the payout and deposit settlement statements. */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

const A4 = { width: 595.28, height: 841.89 };
const MARGIN = 44;
const FOREST = rgb(0.059, 0.239, 0.18);
const INK = rgb(0.08, 0.11, 0.16);
const MUTED = rgb(0.39, 0.45, 0.53);
const LINE = rgb(0.85, 0.88, 0.91);
const PANEL = rgb(0.973, 0.98, 0.988);
const AMBER = rgb(0.996, 0.976, 0.93);

/** The standard PDF fonts only cover Latin-1; anything else would throw. */
export function pdfText(value: string): string {
  return (value ?? "")
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2022/g, "·")
    .replace(/\s+/g, " ")
    .replace(/[^\x20-\x7e\xa0-\xff]/g, "?")
    .trim();
}

export class PdfWriter {
  private page!: PDFPage;
  private y = 0;

  private constructor(
    private readonly doc: PDFDocument,
    private readonly regular: PDFFont,
    private readonly bold: PDFFont,
    private readonly footer: string
  ) {
    this.addPage();
  }

  static async create(title: string, footer: string): Promise<PdfWriter> {
    const doc = await PDFDocument.create();
    doc.setTitle(pdfText(title));
    return new PdfWriter(
      doc,
      await doc.embedFont(StandardFonts.Helvetica),
      await doc.embedFont(StandardFonts.HelveticaBold),
      footer
    );
  }

  private addPage() {
    this.page = this.doc.addPage([A4.width, A4.height]);
    this.y = A4.height - MARGIN;
  }

  private ensure(height: number) {
    if (this.y - height < MARGIN + 18) this.addPage();
  }

  private wrap(text: string, font: PDFFont, size: number, width: number): string[] {
    const lines: string[] = [];
    let line = "";
    for (const word of pdfText(text).split(" ")) {
      let rest = word;
      // A single word longer than the line (a URL, a code) is cut to fit.
      while (font.widthOfTextAtSize(rest, size) > width) {
        let cut = rest.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut -= 1;
        if (line) lines.push(line);
        lines.push(rest.slice(0, cut));
        line = "";
        rest = rest.slice(cut);
      }
      const next = line ? `${line} ${rest}` : rest;
      if (font.widthOfTextAtSize(next, size) > width) {
        lines.push(line);
        line = rest;
      } else line = next;
    }
    lines.push(line);
    return lines;
  }

  private right(text: string, x: number, y: number, size: number, font: PDFFont, color = INK) {
    const safe = pdfText(text);
    this.page.drawText(safe, { x: x - font.widthOfTextAtSize(safe, size), y, size, font, color });
  }

  header(input: { name: string; contact: string; title: string; subtitle: string }) {
    const height = 74;
    this.page.drawRectangle({
      x: 0,
      y: A4.height - height,
      width: A4.width,
      height,
      color: FOREST,
    });
    const white = rgb(1, 1, 1);
    const top = A4.height - 32;
    this.page.drawText(pdfText(input.name).slice(0, 44), { x: MARGIN, y: top, size: 15, font: this.bold, color: white });
    this.page.drawText(pdfText(input.contact).slice(0, 70), { x: MARGIN, y: top - 18, size: 9, font: this.regular, color: white });
    this.right(input.title, A4.width - MARGIN, top, 13, this.bold, white);
    this.right(input.subtitle, A4.width - MARGIN, top - 18, 9, this.regular, white);
    this.y = A4.height - height - 24;
  }

  /** Two-column label/value facts. */
  facts(items: Array<[string, string]>) {
    const column = (A4.width - MARGIN * 2) / 2;
    for (let i = 0; i < items.length; i += 2) {
      const pair = items.slice(i, i + 2).map(([label, value]) => ({
        label,
        lines: this.wrap(value || "-", this.bold, 10, column - 14),
      }));
      const height = 14 + Math.max(...pair.map((p) => p.lines.length)) * 13 + 6;
      this.ensure(height);
      pair.forEach((item, index) => {
        const x = MARGIN + index * column;
        this.page.drawText(pdfText(item.label).toUpperCase(), { x, y: this.y, size: 7, font: this.bold, color: MUTED });
        item.lines.forEach((line, n) =>
          this.page.drawText(line, { x, y: this.y - 13 - n * 13, size: 10, font: this.bold, color: INK })
        );
      });
      this.y -= height;
    }
    this.y -= 4;
  }

  heading(text: string) {
    this.ensure(50);
    this.y -= 8;
    this.page.drawText(pdfText(text), { x: MARGIN, y: this.y, size: 11, font: this.bold, color: FOREST });
    this.y -= 7;
    this.page.drawLine({
      start: { x: MARGIN, y: this.y },
      end: { x: A4.width - MARGIN, y: this.y },
      thickness: 0.8,
      color: LINE,
    });
    this.y -= 14;
  }

  row(label: string, amount: string, options: { strong?: boolean; note?: string } = {}) {
    const font = options.strong ? this.bold : this.regular;
    const lines = this.wrap(label, font, 10, 340);
    const noteLines = options.note ? this.wrap(options.note, this.regular, 8, 340) : [];
    const height = lines.length * 13 + noteLines.length * 10 + 4;
    this.ensure(height);
    this.right(amount, A4.width - MARGIN, this.y, 10, font);
    for (const line of lines) {
      this.page.drawText(line, { x: MARGIN, y: this.y, size: 10, font, color: INK });
      this.y -= 13;
    }
    for (const line of noteLines) {
      this.page.drawText(line, { x: MARGIN, y: this.y + 2, size: 8, font: this.regular, color: MUTED });
      this.y -= 10;
    }
    this.y -= 4;
  }

  total(label: string, amount: string) {
    this.ensure(40);
    this.page.drawRectangle({
      x: MARGIN,
      y: this.y - 16,
      width: A4.width - MARGIN * 2,
      height: 30,
      color: FOREST,
    });
    const white = rgb(1, 1, 1);
    this.page.drawText(pdfText(label), { x: MARGIN + 10, y: this.y - 5, size: 11, font: this.bold, color: white });
    this.right(amount, A4.width - MARGIN - 10, this.y - 5, 13, this.bold, white);
    this.y -= 34;
  }

  /** Boxed panel kept visually apart from the money rows above it. */
  box(title: string, amount: string, note: string, tone: "amber" | "plain" = "plain") {
    const width = A4.width - MARGIN * 2;
    const lines = this.wrap(note, this.regular, 8.5, width - 24);
    const height = 34 + lines.length * 11;
    this.ensure(height + 14);
    this.y -= 6;
    this.page.drawRectangle({
      x: MARGIN,
      y: this.y - height + 10,
      width,
      height,
      color: tone === "amber" ? AMBER : PANEL,
      borderColor: tone === "amber" ? rgb(0.85, 0.6, 0.2) : LINE,
      borderWidth: 1,
    });
    this.page.drawText(pdfText(title), { x: MARGIN + 12, y: this.y - 8, size: 10, font: this.bold, color: INK });
    this.right(amount, A4.width - MARGIN - 12, this.y - 8, 11, this.bold);
    lines.forEach((line, index) =>
      this.page.drawText(line, { x: MARGIN + 12, y: this.y - 23 - index * 11, size: 8.5, font: this.regular, color: MUTED })
    );
    this.y -= height + 6;
  }

  paragraph(text: string) {
    for (const line of this.wrap(text, this.regular, 9, A4.width - MARGIN * 2)) {
      this.ensure(12);
      this.page.drawText(line, { x: MARGIN, y: this.y, size: 9, font: this.regular, color: MUTED });
      this.y -= 12;
    }
    this.y -= 4;
  }

  /** Two signature blocks side by side; images are PNG/JPEG data URLs. */
  async signatures(blocks: Array<{ role: string; name: string; date: string; image?: string }>) {
    this.ensure(100);
    const column = (A4.width - MARGIN * 2) / 2;
    this.y -= 8;
    for (const [index, block] of blocks.entries()) {
      const x = MARGIN + index * column;
      const match = /^data:image\/(png|jpeg);base64,(.+)$/.exec(block.image ?? "");
      if (match) {
        try {
          const bytes = Buffer.from(match[2], "base64");
          const image =
            match[1] === "png" ? await this.doc.embedPng(bytes) : await this.doc.embedJpg(bytes);
          const size = image.scaleToFit(column - 60, 44);
          this.page.drawImage(image, { x, y: this.y - 46, width: size.width, height: size.height });
        } catch {
          // A damaged signature image still leaves the typed name and date.
        }
      }
      this.page.drawLine({
        start: { x, y: this.y - 50 },
        end: { x: x + column - 30, y: this.y - 50 },
        thickness: 0.8,
        color: INK,
      });
      this.page.drawText(pdfText(block.name || "Not signed").slice(0, 40), { x, y: this.y - 62, size: 9, font: this.bold, color: INK });
      this.page.drawText(pdfText(`${block.role}${block.date ? ` - ${block.date}` : ""}`), { x, y: this.y - 73, size: 8, font: this.regular, color: MUTED });
    }
    this.y -= 86;
  }

  async bytes(): Promise<Uint8Array> {
    const pages = this.doc.getPages();
    pages.forEach((page, index) => {
      page.drawText(pdfText(this.footer).slice(0, 110), { x: MARGIN, y: 24, size: 7.5, font: this.regular, color: MUTED });
      const label = `Page ${index + 1} of ${pages.length}`;
      page.drawText(label, {
        x: A4.width - MARGIN - this.regular.widthOfTextAtSize(label, 7.5),
        y: 24,
        size: 7.5,
        font: this.regular,
        color: MUTED,
      });
    });
    return this.doc.save();
  }
}

export function pdfResponse(bytes: Uint8Array, filename: string): Response {
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]+/g, "-")}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
