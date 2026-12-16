import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { functionsFrom, view } from "../../../../docs/tests/mod-view.mjs";

const moduleURL = new URL("./preview.js", import.meta.url);
const preview = functionsFrom(moduleURL, {}, ["binary", "format", "sheetPage", "CSV_ROWS", "CSV_COLS"]);
const readers = host => functionsFrom(new URL("./documents.js", import.meta.url),
  { app: () => ({ platform: "linux" }), appHome: () => "home", ...host }, ["documentPreview", "renderPage"]);
const ok = (stdout = "") => ({ code: 0, stdout });

test("office files are previews with no editable source, including upper-case names", () => {
  for (const ext of ["DOC", "docx", "RTF", "odt", "ppt", "pptx", "odp", "xls", "XLSX", "ods"]) {
    const kind = preview.format("a." + ext);
    assert.equal(kind, /^(xls|ods)/i.test(ext) ? "sheet" : "document");
    assert.ok(preview.binary(kind));
  }
  assert.equal(preview.binary(preview.format("a.csv")), false);
  assert.equal(preview.format("a.docx.txt"), null);
});

test("MuPDF takes over when Poppler can count pages but cannot render", async () => {
  const calls = [];
  const { documentPreview, renderPage } = readers({ exec: async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "pdfinfo") return ok("Pages: 12\n");
    if (cmd === "pdftoppm") throw Error("missing");
    return ok(args[0] === "show" ? "12" : "");
  } });
  const result = await documentPreview("pdf", "tmp", "tmp/file.pdf", async m => {
    await renderPage(m, 3, "out", 160);
    return m;
  });
  assert.equal(result.pages, 12);
  assert.equal(result.renderer, "mutool");
  assert.deepEqual(calls.at(-1), ["mutool", "draw", "-q", "-w", "160", "-h", "160", "-o", "out.png", "tmp/file.pdf", "3"]);
});

test("macOS uses textutil when LibreOffice is missing and remembers the probes", async () => {
  const calls = [];
  const { documentPreview } = readers({ app: () => ({ platform: "macos" }), exec: async cmd => {
    calls.push(cmd);
    if (cmd === "/usr/bin/textutil") return ok("text");
    throw Error("missing");
  } });
  for (const ext of ["docx", "rtf"]) {
    const result = await documentPreview("document", "tmp", "tmp/file." + ext);
    assert.equal(result.plain, "text");
  }
  assert.equal(calls.filter(c => c === "soffice").length, 1);
});

test("Windows Office conversion uses a separate profile and falls back to Python when unavailable", async () => {
  const jobs = [];
  const { documentPreview } = readers({ app: () => ({ platform: "windows" }), mkdir: async () => {},
    writeFile: async (_path, data) => assert.match(data, /MacroSecurityLevel.*<value>3/),
    exec: async (cmd, args) => {
      if (cmd === "py") return args.includes("portable") ? ok('{"plain":"slides"}') : ok();
      if (cmd === "soffice" && args.includes("--version")) return ok("LibreOffice");
      if (cmd === "soffice") jobs.push(args);
      throw Error("unavailable");
    } });
  const out = await documentPreview("document", "C:/temp dir", "C:/temp dir/file.pptx");
  assert.equal(out.plain, "slides");
  assert.equal(jobs[0][0], "-env:UserInstallation=file:///C:/temp%20dir/profile");
  assert.equal(jobs[0].at(-1), "C:/temp dir/file.pptx");
  await assert.rejects(documentPreview("document", "tmp", "tmp/file.ppt"), /LibreOffice/);
});

test("sheets use the grid's row and column pages and never enter CSV editing", () => {
  const editor = view(new URL("./main.js", import.meta.url), {
    previews: preview, VirtualListScrollHandle: { new: () => ({ scroll_to_item() {} }) },
  });
  const rows = Array.from({ length: 60 }, (_, i) => Array.from({ length: 30 }, (_, j) => i + "," + j));
  const d = { kind: "sheet", id: 1, side: { active: 1 }, media: { sheets: [
    { rows }, { csv: 'one;two,three\n"four,five",six' },
  ] } };
  editor.docs = [d];
  editor.selectSheet(d, 0);
  editor.previewPage(d, 1);
  editor.csvColumns(d, 1);
  assert.equal(d.csv.rows[0].cells[0].label, "50,24");
  editor.selectSheet(d, 1);
  assert.equal(d.csv.page, 0);
  assert.equal(d.csv.columnPage, 0);
  assert.equal(d.csv.rows[1].cells[0].label, "four,five");
  editor.startCsv(d, 0, 0);
  assert.equal(d.csvEdit, undefined);
});

function portableSample(body) {
  const helper = fileURLToPath(new URL("./document-preview.py", import.meta.url));
  const script = `
import json, tempfile, runpy, sys, zipfile
from pathlib import Path
read = runpy.run_path(sys.argv[1])["portable"]
with tempfile.TemporaryDirectory() as folder:
    def sample(ext, parts):
        path = Path(folder) / ("sample." + ext)
        with zipfile.ZipFile(path, "w") as archive:
            for name, value in parts.items():
                archive.writestr(name, value)
        return read(path)
${body}
`;
  const result = execFileSync(process.platform === "win32" ? "python" : "python3", ["-B", "-c", script, helper]);
  return JSON.parse(result);
}

test("portable readers handle sparse sheets, repeated cells, missing slide indexes and oversized repeats", () => {
  const result = portableSample(`
    book = sample("xlsx", {
        "xl/workbook.xml": '<workbook><sheets><sheet name="First" id="r9"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="r9" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
        "xl/sharedStrings.xml": '<sst><si><t>Hello</t></si></sst>',
        "xl/worksheets/sheet2.xml": '<worksheet><sheetData><row r="2"><c r="B2" t="s"><v>0</v></c><c r="C2"><f>1+2</f><v>3</v></c></row></sheetData></worksheet>'})
    ods = sample("ods", {"content.xml": '<doc><spreadsheet><table name="T"><table-row number-rows-repeated="9999999"><table-cell number-columns-repeated="2"><p>X</p></table-cell></table-row></table></spreadsheet></doc>'})
    slides = sample("pptx", {"ppt/slides/slide10.xml":"<p>B</p>", "ppt/slides/slide2.xml":"<p>A</p>"})
    print(json.dumps([book, ods["clipped"], len(ods["sheets"][0]["rows"]), ods["sheets"][0]["rows"][0], slides]))
`);
  assert.deepEqual(result, [{ sheets: [{ name: "First", rows: [[], ["", "Hello", "3"]] }], clipped: false },
    true, 5000, ["X", "X"], { plain: "A\n\nB", clipped: false }]);
});

test("LibreOffice workbooks follow export order even when directory order differs", async () => {
  const { documentPreview } = readers({
    mkdir: async () => {}, writeFile: async () => {}, readFile: async () => "a,b",
    readdir: async () => ["file-Inventory.csv", "file-Items.csv", "file.xls", "profile"],
    exec: async (cmd, args) => cmd !== "soffice" ? { code: 1 } : args.includes("--version") ? ok() :
      ok("Writing sheet Items -> dir/file-Items.csv\nWriting sheet Inventory -> dir/file-Inventory.csv"),
  });
  const result = await documentPreview("sheet", "dir", "dir/file.xls", null, async () => ({ size: 3 }));
  assert.deepEqual(Array.from(result.sheets, sheet => sheet.name), ["Items", "Inventory"]);
});

test("a jump during prefetch retains the cache but the new page starts its own queue", async () => {
  const { readMedia } = functionsFrom(moduleURL, {}, ["readMedia"]);
  const cache = new Map([[2, { asset: "two.png", width: 800, height: 900 }]]);
  const old = { pages: 4, page: 1, kind: "pdf", key: "stamp", path: "test.pdf", cache, loading: true };
  const page = await readMedia("test.pdf", null, "pdf", { key: old.key }, old, 2);
  assert.equal(page.cache, cache);
  assert.equal(page.loading, false);
  assert.equal(page.asset, "two.png");
});

test("Windows staging, metadata and opening preserve each kind of apostrophe", async () => {
  const commands = [];
  const windows = functionsFrom(moduleURL, {
    app: () => ({ platform: "windows" }),
    exec: async (cmd, args) => {
      assert.equal(cmd, "powershell.exe");
      commands.push(args.at(-1));
      return ok("3 1234");
    },
  }, ["stage", "openExternal", "literal"]);
  const path = "C:/files/a'b‘c’d‚e‛f.docx";
  const quoted = "'C:/files/a''b‘‘c’’d‚‚e‛‛f.docx'";
  await windows.stage(path, null, { size: 3, key: "3 1234" }, "C:/cache/file.docx");
  await windows.openExternal(path, null);
  assert.ok(commands[0].includes("Copy-Item -LiteralPath " + quoted));
  assert.ok(commands[2].includes("Get-Item -LiteralPath " + quoted));
  assert.ok(commands[3].includes("Invoke-Item -LiteralPath " + quoted));
  if (process.platform === "win32") {
    const output = execFileSync("powershell.exe", ["-NoProfile", "-Command",
      "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Write-Output " + windows.literal(path)]);
    assert.equal(output.toString().trim(), path);
  }
});

test("portable previews preserve explicit spaces, tabs and breaks in paragraphs and sheet cells", () => {
  const result = portableSample(`
    p = '<text:p xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">A<text:s/>B<text:span><text:s text:c="3"/>C</text:span><text:tab text:tab-ref="1"/>D<text:line-break/>E</text:p>'
    doc = sample("odt", {"content.xml": p})
    big = sample("odt", {"content.xml": p.replace('c="3"', 'c="999999999"')})
    sheet = sample("ods", {"content.xml": '<doc><spreadsheet><table><table-row><table-cell>' + p + '</table-cell></table-row></table></spreadsheet></doc>'})
    word = sample("docx", {"word/document.xml": '<w:p xmlns:w="urn:word"><w:r><w:t>one</w:t><w:tab/><w:t>two</w:t><w:br/>three<w:cr/>four</w:r></w:p>'})
    print(json.dumps([doc["plain"], sheet["sheets"][0]["rows"][0][0], word["plain"], len(big["plain"])]))
`);
  const text = "A B   C\tD\nE";
  assert.deepEqual(result, [text, text, "one\ttwo\nthree\nfour", text.length - 3 + 500]);
});

test("portable slides follow r:id order, excluding external links and unused slide parts", () => {
  const slides = portableSample(`
    slides = sample("pptx", {
        "ppt/presentation.xml": '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldIdLst><p:sldId id="256" r:id="r9"/><p:sldId id="257" r:id="r2"/><p:sldId id="258" r:id="r1"/></p:sldIdLst></p:presentation>',
        "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="r1" Type="rel/slide" Target="slides/slide1.xml"/><Relationship Id="r9" Type="rel/slide" Target="/ppt/slides/slide2.xml"/><Relationship Id="r2" Type="rel/slide" TargetMode="External" Target="slides/slide3.xml"/></Relationships>',
        "ppt/slides/slide1.xml": "<p>last</p>", "ppt/slides/slide2.xml": "<p>first</p>",
        "ppt/slides/slide3.xml": "<p>external</p>", "ppt/slides/slide4.xml": "<p>unused</p>"})
    print(json.dumps(slides))
`);
  assert.equal(slides.plain, "first\n\nlast");
});

test("portable ODT and ODS previews read inline text beyond Python's recursion limit", () => {
  const result = portableSample(`
    depth = sys.getrecursionlimit() + 100
    p = '<text:p xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">A'
    p += '<text:span>' * depth + 'B<text:s text:c="2"/>C</text:span>D'
    p += '</text:span>' * (depth - 1) + 'E<text:tab/>F</text:p>'
    doc = sample("odt", {"content.xml": p})
    sheet = sample("ods", {"content.xml": '<doc><spreadsheet><table><table-row><table-cell>' + p + '</table-cell></table-row></table></spreadsheet></doc>'})
    print(json.dumps([doc, sheet]))
`);
  const text = "AB  CDE\tF";
  assert.deepEqual(result, [{ plain: text, clipped: false },
    { sheets: [{ name: "Sheet", rows: [[text]] }], clipped: false }]);
});

test("text previews stop expanding separator runs at the document and cell limits", () => {
  const result = portableSample(`
    # A full expansion would produce five million spaces. Count visited runs
    # to check the reader stops early, independently of machine memory usage.
    module = read.__globals__
    original = module["attr"]
    runs = []
    def counted(node, name, default=""):
        if name == "c" and node.tag.endswith("}s"):
            runs.append(1)
        return original(node, name, default)
    module["attr"] = counted
    p = '<text:p xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">X<text:tab/>Y<text:line-break/>' + '<text:s text:c="500"/>' * 10000 + 'end</text:p>'
    doc = sample("odt", {"content.xml": p})
    doc_runs = len(runs)
    runs.clear()
    sheet = sample("ods", {"content.xml": '<doc><spreadsheet><table><table-row><table-cell>' + p + '</table-cell></table-row></table></spreadsheet></doc>'})
    cell = sheet["sheets"][0]["rows"][0][0]
    print(json.dumps([doc["clipped"], len(doc["plain"]), doc["plain"][:4], doc_runs, sheet["clipped"], len(cell), cell[:4], len(runs)]))
`);
  assert.deepEqual(result, [true, 200000, "X\tY\n", 400, true, 500, "X\tY\n", 1]);
});

test("ODS text shares a character limit across repeated cells, rows and sheets", () => {
  const result = portableSample(`
    row = '<table-row number-rows-repeated="100"><table-cell number-columns-repeated="3"><p>' + 'X' * 500 + '</p></table-cell></table-row>'
    data = '<doc><spreadsheet><table name="A">' + row + '</table><table name="B">' + row + '</table></spreadsheet></doc>'
    book = sample("ods", {"content.xml": data})
    print(json.dumps([book["clipped"], [sum(len(cell) for row in s["rows"] for cell in row) for s in book["sheets"]]]))
`);
  assert.deepEqual(result, [true, [150000, 50000]]);
});
