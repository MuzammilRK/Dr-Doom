const fs = require("fs");
const path = require("path");
const { pickSentences, findTopics } = require("./extract.cjs");

function wrap(text, width) {
  const words = String(text || "").split(/\s+/);
  const lines = [];
  let line = "";
  for (const word of words) {
    if ((line + " " + word).trim().length > width) {
      if (line) lines.push(line.trim());
      line = word;
    } else {
      line += " " + word;
    }
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

async function writePdf(file, report) {
  const { PDFDocument, StandardFonts, rgb } = require("pdf-lib");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page = doc.addPage([595, 842]);
  let y = 800;
  const margin = 56;

  const newPage = () => {
    page = doc.addPage([595, 842]);
    y = 800;
  };
  const draw = (text, size, useBold, color) => {
    const lines = wrap(text, size > 14 ? 34 : 78);
    for (const line of lines) {
      if (y < 60) newPage();
      page.drawText(line, {
        x: margin,
        y,
        size,
        font: useBold ? bold : font,
        color: color || rgb(0.13, 0.11, 0.09),
      });
      y -= size + 6;
    }
  };

  draw(report.title, 22, true, rgb(0.98, 0.42, 0.08));
  y -= 4;
  draw(new Date(report.createdAt).toLocaleString(), 9, false, rgb(0.4, 0.37, 0.34));
  y -= 10;
  for (const section of report.sections) {
    if (y < 120) newPage();
    draw(section.heading, 14, true, rgb(0.98, 0.42, 0.08));
    y -= 2;
    for (const para of section.paragraphs) {
      draw(para, 11, false);
      y -= 6;
    }
    if (section.bullets && section.bullets.length) {
      for (const bullet of section.bullets) draw(`- ${bullet}`, 10.5, false);
      y -= 4;
    }
    y -= 8;
  }
  if (report.sources && report.sources.length) {
    if (y < 120) newPage();
    draw("Sources", 14, true);
    for (const s of report.sources) draw(s, 9, false, rgb(0.4, 0.37, 0.34));
  }
  fs.writeFileSync(file, await doc.save());
}

async function writeDocx(file, report) {
  const { Document, Packer, Paragraph, HeadingLevel, TextRun } = require("docx");
  const children = [
    new Paragraph({ text: report.title, heading: HeadingLevel.TITLE }),
    new Paragraph({
      children: [new TextRun({ text: `Generated ${new Date(report.createdAt).toLocaleString()} by Dr Doom`, italics: true, size: 18 })],
    }),
  ];
  for (const section of report.sections) {
    children.push(new Paragraph({ text: section.heading, heading: HeadingLevel.HEADING_1 }));
    for (const para of section.paragraphs) children.push(new Paragraph({ children: [new TextRun(para)] }));
    for (const bullet of section.bullets || []) children.push(new Paragraph({ text: bullet, bullet: { level: 0 } }));
  }
  if (report.sources && report.sources.length) {
    children.push(new Paragraph({ text: "Sources", heading: HeadingLevel.HEADING_2 }));
    for (const s of report.sources) children.push(new Paragraph({ children: [new TextRun({ text: s, size: 18 })] }));
  }
  const doc = new Document({ sections: [{ properties: {}, children }] });
  fs.writeFileSync(file, await Packer.toBuffer(doc));
}

async function writePptx(file, deck) {
  const PptxGenJS = require("pptxgenjs");
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  const accent = "FF7A1A";
  const dark = "221C17";
  const cream = "FFFDF9";

  deck.slides.forEach((slideData, index) => {
    const slide = pptx.addSlide();
    slide.background = { color: index === 0 ? "FF7A1A" : cream };
    if (index === 0) {
      slide.addText(deck.title, {
        x: 0.7, y: 1.4, w: 11.9, h: 1.6, fontSize: 40, bold: true, color: "FFFFFF",
      });
      slide.addText(deck.subtitle || "Prepared by Dr Doom", {
        x: 0.7, y: 3.2, w: 11.9, h: 1, fontSize: 16, color: "FFF4E8",
      });
      return;
    }
    slide.addText(slideData.title, {
      x: 0.6, y: 0.4, w: 12, h: 0.9, fontSize: 28, bold: true, color: dark,
    });
    slide.addShape(pptx.ShapeType.rect, { x: 0.6, y: 1.3, w: 1.2, h: 0.08, fill: { color: accent } });
    slide.addText(
      slideData.bullets.map((text) => ({ text, options: { bullet: { code: "2022" }, breakLine: true } })),
      { x: 0.8, y: 1.7, w: 11.6, h: 4.6, fontSize: 18, color: "3B332C", lineSpacingMultiple: 1.4 },
    );
    slide.addText(`Dr Doom  |  ${index + 1}`, {
      x: 0.6, y: 7.05, w: 6, h: 0.3, fontSize: 9, color: "9C8F84",
    });
  });

  await pptx.writeFile({ fileName: file });
}

function writeMarkdown(file, report) {
  const lines = [`# ${report.title}`, "", `_Generated ${new Date(report.createdAt).toLocaleString()}_`, ""];
  for (const section of report.sections) {
    lines.push(`## ${section.heading}`, "");
    for (const para of section.paragraphs) lines.push(para, "");
    for (const bullet of section.bullets || []) lines.push(`- ${bullet}`);
    if (section.bullets && section.bullets.length) lines.push("");
  }
  if (report.sources && report.sources.length) {
    lines.push("## Sources", "");
    for (const s of report.sources) lines.push(`- ${s}`);
  }
  fs.writeFileSync(file, lines.join("\n"));
}

async function writeQuestions(file, questions) {
  const lines = ["# Question and Answer Set", ""];
  questions.forEach((q, i) => {
    lines.push(`## Q${i + 1}. ${q.question}`, "", q.answer, "", `Source: ${q.source}`, "");
  });
  fs.writeFileSync(file, lines.join("\n"));
}

function buildReport({ instruction, sources, topics, user }) {
  const allText = sources.map((s) => s.text).join("\n\n");
  const sentences = pickSentences(allText, 14);
  const bullets = topics.length ? topics : sentences.slice(0, 8);
  const sourceNames = sources.map((s) => s.name).join(", ") || "your instruction";
  return {
    title: titleFromInstruction(instruction),
    createdAt: new Date().toISOString(),
    sections: [
      {
        heading: "Overview",
        paragraphs: [
          `This report answers your request: "${instruction}". Victor read ${sourceNames} and planned the work with the document, research and writer agents.`,
          `The material contains about ${allText.split(/\s+/).filter(Boolean).length} words. The key points below come from the uploaded material.`,
        ],
      },
      {
        heading: "Key points",
        paragraphs: [`These are the main ideas found in the source${topics.length > 1 ? "s" : ""}.`],
        bullets: bullets.slice(0, 8).map((b) => (b.length > 140 ? b.slice(0, 137) + "..." : b)),
      },
      {
        heading: "What it means",
        paragraphs: [
          sentences[3] ||
            "The material is best read as a set of connected ideas: first the background, then the method, then the result.",
          user
            ? `${user.name}, based on your survey you prefer ${user.style || "detailed"} answers. This report follows that style.`
            : "This report is written for a general reader.",
        ],
      },
      {
        heading: "Recommended next steps",
        paragraphs: ["Use this report with the slides for a short walkthrough."],
        bullets: [
          "Check page references in the verification report before you present.",
          "Ask Victor to change the tone, length or format at any time.",
          "Upload more files to add their evidence to this report.",
        ],
      },
    ],
    sources: sources
      .filter((s) => s.pages && s.pages.length)
      .slice(0, 6)
      .map((s) => `${s.name}`),
  };
}

function buildDeck(report) {
  const slides = [
    {
      title: "Key points",
      bullets: report.sections
        .find((s) => s.heading === "Key points")
        ?.bullets.slice(0, 5) || ["No source text was available."],
    },
    {
      title: "What it means",
      bullets: [
        report.sections.find((s) => s.heading === "What it means")?.paragraphs[0] || "",
        "Sources are checked by the verification agent before delivery.",
      ].filter(Boolean),
    },
    {
      title: "Next steps",
      bullets: report.sections.find((s) => s.heading === "Recommended next steps")?.bullets || [],
    },
  ];
  return { title: report.title, subtitle: "Prepared by Dr Doom", slides };
}

function titleFromInstruction(text) {
  const raw = String(text || "Victor report").replace(/\s+/g, " ").trim();
  const parts = raw.split(/[,.;]\s*/).filter((p) => p.length > 8);
  let clean = parts.find((p) => /report|slide|present|summar|question|note|analy|compar|deck/i.test(p)) || parts[0] || raw;
  clean = clean
    .replace(/^(please\s+)?(read|open|analy[sz]e|summari[sz]e|create|make|generate|prepare|write|build|turn)\s+/i, "")
    .replace(/^(the\s+)?uploaded\s+/i, "")
    .replace(/^(a|an|the)\s+/i, "")
    .trim();
  const short = clean.length > 58 ? clean.slice(0, 55) + "..." : clean;
  return short.charAt(0).toUpperCase() + short.slice(1);
}

function evidenceLines(sources) {
  const out = [];
  for (const s of sources) {
    if (s.pages && s.pages.length) {
      s.pages.slice(0, 4).forEach((p) => {
        const first =
          pickSentences(p.text, 1)[0] ||
          String(p.text || "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 120);
        if (first) out.push(`${s.name} p.${p.page}: ${first.slice(0, 120)}`);
      });
    }
  }
  return out;
}

module.exports = {
  writePdf,
  writeDocx,
  writePptx,
  writeMarkdown,
  writeQuestions,
  buildReport,
  buildDeck,
  titleFromInstruction,
  evidenceLines,
  wrap,
};
