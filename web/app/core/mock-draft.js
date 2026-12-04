/* 从真实提纲与证据构造确定性的模拟提纲/初稿。v0.3：支持 sectionIndex/paragraphIndex 单段协议并保留整篇、逐部分兼容。 */

const MARK = "（JSON）：";
function inputOf(request) {
  const content = String(request?.messages?.[1]?.content || ""), at = content.lastIndexOf(MARK);
  try { return JSON.parse(content.slice(at + MARK.length)); } catch { return {}; }
}

export function mockOutline(request, scenario = "") {
  const input = inputOf(request), docs = [...new Set((input.evidence || []).map(q => q.doc))];
  const value = { sections: ["研究背景与意义", "国内外研究现状", "研究缺口与选题依据"].map((name, i) => ({
    name,
    paragraphs: [0, 1].map(j => ({
      text: "（模拟提纲）" + name + "第 " + (j + 1) + "段，围绕“" + String(input.title || "候选选题") + "”组织对应证据。",
      docs: [...new Set([docs[(i + j) % docs.length], docs[(i + j + 1) % docs.length]])],
    })),
  })) };
  if (scenario === "invalid-ref" && value.sections[0]?.paragraphs[0]) value.sections[0].paragraphs[0].docs = ["W99"];
  if (scenario === "invalid-missing" && value.sections[0]?.paragraphs[0]) delete value.sections[0].paragraphs[0].docs;
  return JSON.stringify(value);
}

function sentenceText(section, paragraph, sentence) {
  let value = "（模拟初稿）" + section + "第" + paragraph + "段第" + sentence + "句，围绕候选选题说明研究背景、已有方法和仍需验证的问题，引用本段允许的文献与已核实摘录。";
  while (Array.from(value).length < 78) value += "这些内容仅用于流程测试，仍需作者结合原文核实并改写。";
  return value;
}

function mockDraftParagraph(request, scenario, input) {
  const paragraph = input.paragraph, evidence = input.evidence || [], sectionIndex = request.meta.sectionIndex, paragraphIndex = request.meta.paragraphIndex;
  const value = { id: paragraph.id, sentences: [0, 1, 2].map(local => {
    const doc = paragraph.docs[local % paragraph.docs.length], q = evidence.find(x => x.doc === doc);
    let quote = q?.quote || "Q999";
    if (scenario === "invalid-ref" && local === 0) return { text: sentenceText(input.section.name, paragraph.id, local + 1), doc: "W99", quote };
    if (scenario === "draft-q-mismatch" && sectionIndex === 0 && paragraphIndex === 0 && local === 0) quote = "Q999";
    if (scenario === "draft-unverified" && sectionIndex > 0 && paragraphIndex === 0 && local < 2) quote = "Q999";
    return { text: sentenceText(input.section.name, paragraph.id, local + 1), doc, quote };
  }) };
  if (scenario === "invalid-missing") delete value.sentences;
  return JSON.stringify({ paragraph: value });
}

export function mockDraft(request, scenario = "") {
  const input = inputOf(request);
  if (Number.isInteger(request?.meta?.paragraphIndex) && request?.meta?.paragraphId) return mockDraftParagraph(request, scenario, input);
  const outline = input.outline || (input.section ? { sections: [input.section] } : { sections: [] }), evidence = input.evidence || [];
  const requestedIndex = Number.isInteger(request?.meta?.sectionIndex) ? request.meta.sectionIndex : null;
  let sentenceNumber = 0, changedRef = false;
  const sections = outline.sections.map((section, sectionIndex) => {
    let inSection = 0;
    const sourceIndex = requestedIndex === null ? sectionIndex : requestedIndex;
    return {
      name: section.name,
      paragraphs: section.paragraphs.map(paragraph => ({
        id: paragraph.id,
        sentences: [0, 1, 2].map(() => {
          const at = sentenceNumber++, local = inSection++;
          const doc = paragraph.docs[at % paragraph.docs.length];
          const q = evidence.find(x => x.doc === doc);
          let quote = q?.quote || "Q999";
          if (scenario === "invalid-ref" && !changedRef) { changedRef = true; return { text: sentenceText(section.name, paragraph.id, at + 1), doc: "W99", quote }; }
          if (scenario === "draft-q-mismatch" && at === 0) quote = "Q999";
          if (scenario === "draft-unverified" && sourceIndex > 0 && local < 2) quote = "Q999";
          return { text: sentenceText(section.name, paragraph.id, at + 1), doc, quote };
        }),
      })),
    };
  });
  if (scenario === "invalid-missing" && sections[0]?.paragraphs[0]) delete sections[0].paragraphs[0].sentences;
  return JSON.stringify(requestedIndex === null ? { sections } : { section: sections[0] });
}
