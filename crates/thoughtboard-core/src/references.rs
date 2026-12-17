use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(crate) const REFERENCE_SELECT: &str = "SELECT json_object('id',id,'title',title,'authors',json(authors_json),'year',year,'doi',doi,'raw_citation',raw_citation,'metadata_status',metadata_status,'metadata_source',metadata_source,'publication_date',publication_date,'venue',venue,'url',url,'notes',notes,'tags',json(tags_json),'parse_confidence',parse_confidence,'revision',revision) FROM bibliography";
#[derive(Debug, Clone, Default, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(default, deny_unknown_fields)]
pub struct Author {
    pub family: String,
    pub given: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(default, deny_unknown_fields)]
pub struct ReferenceInput {
    pub title: String,
    pub authors: Vec<Author>,
    pub year: Option<i64>,
    pub doi: String,
    pub publication_date: String,
    pub venue: String,
    pub url: String,
    pub notes: String,
    pub tags: Vec<String>,
    pub raw_citation: String,
    pub metadata_status: String,
    pub metadata_source: String,
    pub parse_confidence: Option<f64>,
}
impl Default for ReferenceInput {
    fn default() -> Self {
        Self {
            title: String::new(),
            authors: vec![],
            year: None,
            doi: String::new(),
            publication_date: String::new(),
            venue: String::new(),
            url: String::new(),
            notes: String::new(),
            tags: vec![],
            raw_citation: String::new(),
            metadata_status: "unverified".into(),
            metadata_source: "manual".into(),
            parse_confidence: None,
        }
    }
}
impl ReferenceInput {
    pub(crate) fn validate(&self) -> Result<()> {
        if self.title.trim().is_empty()
            || self.title.len() > 10_000
            || self.authors.len() > 1000
            || self.tags.len() > 1000
            || serde_json::to_string(self)?.len() > 1_000_000
            || self.year.is_some_and(|y| !(1..=9999).contains(&y))
            || !["verified", "unverified"].contains(&self.metadata_status.as_str())
            || self
                .parse_confidence
                .is_some_and(|n| !n.is_finite() || !(0. ..=1.).contains(&n))
        {
            return Err(Error::Validation(
                "请检查文献标题、年份、核对状态与字段长度".into(),
            ));
        }
        if !self.url.is_empty()
            && !self.url.starts_with("https://")
            && !self.url.starts_with("http://")
        {
            return Err(Error::Validation(
                "文献网址须以 http:// 或 https:// 开头".into(),
            ));
        }
        Ok(())
    }
}
fn author(text: &str) -> Author {
    let text = text.trim().trim_matches(['{', '}']);
    if let Some((family, given)) = text.split_once(',') {
        Author {
            family: family.trim().into(),
            given: given.trim().into(),
        }
    } else if text.contains(' ') {
        let (given, family) = text.rsplit_once(' ').unwrap();
        Author {
            family: family.into(),
            given: given.into(),
        }
    } else {
        Author {
            family: text.into(),
            given: String::new(),
        }
    }
}
fn year(text: &str) -> Option<i64> {
    text.split(|c: char| !c.is_ascii_digit())
        .find(|s| s.len() == 4)
        .and_then(|s| s.parse().ok())
}
fn doi(text: &str) -> String {
    text.trim()
        .trim_start_matches("https://doi.org/")
        .trim_start_matches("http://dx.doi.org/")
        .trim_start_matches("doi:")
        .trim()
        .to_owned()
}
fn preview(reference: ReferenceInput, warnings: Vec<String>) -> Value {
    json!({"reference":reference,"warnings":warnings})
}
// A bounded parser for ordinary BibTeX entries. Nested braces, quoted values,
// multiline fields and ordered authors are handled; macros/LaTeX remain raw and flagged.
fn bibtex(text: &str) -> Result<Vec<Value>> {
    let bytes = text.as_bytes();
    let mut i = 0;
    let mut result = vec![];
    while i < bytes.len() {
        if bytes[i] != b'@' {
            i += 1;
            continue;
        }
        let start = i;
        i += 1;
        let kind_start = i;
        while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
            i += 1;
        }
        let kind = text[kind_start..i].to_ascii_lowercase();
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i == bytes.len() || !b"{(".contains(&bytes[i]) {
            return Err(Error::Validation("BibTeX 条目缺少起始括号".into()));
        }
        let close = if bytes[i] == b'{' { b'}' } else { b')' };
        i += 1;
        let body_start = i;
        let mut depth = 0;
        let mut quoted = false;
        while i < bytes.len() {
            let c = bytes[i];
            if c == b'\\' {
                i = (i + 2).min(bytes.len());
                continue;
            }
            if c == b'"' && depth == 0 {
                quoted = !quoted;
            }
            if !quoted {
                if c == close && depth == 0 {
                    break;
                }
                if c == b'{' {
                    depth += 1;
                }
                if c == b'}' {
                    depth -= 1;
                }
            }
            i += 1;
        }
        if i == bytes.len() {
            return Err(Error::Validation("BibTeX 括号未闭合，请检查原文".into()));
        }
        let body = &text[body_start..i];
        i += 1;
        if ["comment", "preamble", "string"].contains(&kind.as_str()) {
            continue;
        }
        let mut warnings = vec!["导入字段未经联网核验，请对照原文确认。".into()];
        let mut fields = BTreeMap::<String, String>::new();
        let b = body.as_bytes();
        let mut pos = body.find(',').map(|p| p + 1).unwrap_or(body.len());
        while pos < b.len() {
            while pos < b.len() && (b[pos].is_ascii_whitespace() || b[pos] == b',') {
                pos += 1;
            }
            let key_start = pos;
            while pos < b.len() && (b[pos].is_ascii_alphanumeric() || b[pos] == b'_') {
                pos += 1;
            }
            if pos == key_start {
                warnings.push("有字段无法识别，已保留原文。".into());
                break;
            }
            let key = body[key_start..pos].to_ascii_lowercase();
            while pos < b.len() && b[pos].is_ascii_whitespace() {
                pos += 1;
            }
            if pos == b.len() || b[pos] != b'=' {
                warnings.push("有字段缺少等号。".into());
                break;
            }
            pos += 1;
            while pos < b.len() && b[pos].is_ascii_whitespace() {
                pos += 1;
            }
            let start_value = pos;
            let mut nesting = 0;
            let mut quotes = false;
            while pos < b.len() {
                let c = b[pos];
                if c == b'\\' {
                    pos = (pos + 2).min(b.len());
                    continue;
                }
                if c == b'"' && nesting == 0 {
                    quotes = !quotes;
                }
                if !quotes {
                    if c == b'{' {
                        nesting += 1;
                    }
                    if c == b'}' {
                        nesting -= 1;
                    }
                    if c == b',' && nesting == 0 {
                        break;
                    }
                }
                pos += 1;
            }
            let raw = body[start_value..pos].trim();
            let value = if (raw.starts_with('{') && raw.ends_with('}'))
                || (raw.starts_with('"') && raw.ends_with('"'))
            {
                &raw[1..raw.len() - 1]
            } else {
                raw
            };
            if raw.contains('#')
                || value.contains('\\')
                || (!raw.starts_with(['{', '"']) && raw.chars().any(char::is_alphabetic))
            {
                warnings.push("包含宏、拼接或 LaTeX，相关字段需手工核对。".into());
            }
            fields.insert(key, value.to_owned());
        }
        let get = |k: &str| fields.get(k).cloned().unwrap_or_default();
        let title = get("title").replace(['{', '}'], "");
        if title.is_empty() {
            warnings.push("未识别标题，保存前请补充。".into());
        }
        let authors = get("author")
            .split(" and ")
            .filter(|s| !s.trim().is_empty())
            .map(author)
            .collect();
        let venue = if fields.contains_key("journal") {
            get("journal")
        } else {
            get("booktitle")
        };
        result.push(preview(
            ReferenceInput {
                title,
                authors,
                year: year(&get("year")),
                doi: doi(&get("doi")),
                venue,
                url: get("url"),
                notes: get("note"),
                raw_citation: text[start..i].into(),
                metadata_source: "bibtex".into(),
                parse_confidence: Some(0.8),
                ..Default::default()
            },
            warnings,
        ));
        if result.len() > 500 {
            return Err(Error::Validation("一次最多解析 500 条文献".into()));
        }
    }
    Ok(result)
}
fn ris(text: &str) -> Result<Vec<Value>> {
    let mut result = vec![];
    let mut fields = BTreeMap::<String, Vec<String>>::new();
    let mut raw = String::new();
    let mut last = String::new();
    fn finish(fields: &BTreeMap<String, Vec<String>>, raw: &str) -> Value {
        let get = |keys: &[&str]| {
            keys.iter()
                .find_map(|k| fields.get(*k).and_then(|v| v.first()))
                .cloned()
                .unwrap_or_default()
        };
        let authors = fields
            .get("AU")
            .or_else(|| fields.get("A1"))
            .map(|a| a.iter().map(|a| author(a)).collect())
            .unwrap_or_default();
        let date = get(&["PY", "Y1", "DA"]);
        let title = get(&["TI", "T1", "CT"]);
        let mut warnings = vec!["导入字段未经联网核验，请对照原文确认。".into()];
        if title.is_empty() {
            warnings.push("未识别标题，保存前请补充。".into());
        }
        preview(
            ReferenceInput {
                title,
                authors,
                year: year(&date),
                publication_date: date,
                doi: doi(&get(&["DO"])),
                venue: get(&["JO", "JF", "T2", "JA"]),
                url: get(&["UR"]),
                notes: get(&["N1", "AB"]),
                tags: fields.get("KW").cloned().unwrap_or_default(),
                raw_citation: raw.into(),
                metadata_source: "ris".into(),
                parse_confidence: Some(0.85),
                ..Default::default()
            },
            warnings,
        )
    }
    for line in text.lines() {
        if line.starts_with("TY  -") && !fields.is_empty() {
            return Err(Error::Validation("RIS 条目缺少 ER 结束标记".into()));
        }
        raw.push_str(line);
        raw.push('\n');
        if line.len() >= 5
            && line.as_bytes()[2..5] == *b"  -"
            && line.as_bytes()[..2].iter().all(u8::is_ascii_alphanumeric)
        {
            let tag = &line[..2];
            let value = line[5..].trim();
            if tag == "ER" {
                result.push(finish(&fields, &raw));
                fields.clear();
                raw.clear();
                last.clear();
            } else {
                fields.entry(tag.into()).or_default().push(value.into());
                last = tag.into();
            }
        } else if let Some(value) = fields.get_mut(&last).and_then(|v| v.last_mut()) {
            value.push(' ');
            value.push_str(line.trim());
        }
        if result.len() > 500 {
            return Err(Error::Validation("一次最多解析 500 条文献".into()));
        }
    }
    if !fields.is_empty() {
        return Err(Error::Validation("RIS 条目缺少 ER 结束标记".into()));
    }
    Ok(result)
}
pub fn parse_references(text: &str) -> Result<Value> {
    let text = text.trim();
    if text.is_empty() || text.len() > 1_000_000 {
        return Err(Error::Validation("请粘贴引用内容，单次不超过 1 MB".into()));
    }
    let entries = if text.starts_with('@') {
        bibtex(text)?
    } else if text.lines().any(|l| l.starts_with("TY  -")) {
        ris(text)?
    } else {
        // Conservative plain citation heuristic: keep the complete original and never
        // claim a guessed title/author is verified. Each blank-separated paragraph is one citation.
        let mut entries = vec![];
        for raw in text.split("\n\n").filter(|s| !s.trim().is_empty()) {
            let y = year(raw);
            let ytext = y.map(|v| v.to_string()).unwrap_or_default();
            let (authors, title) =
                if let Some(pos) = (!ytext.is_empty()).then(|| raw.find(&ytext)).flatten() {
                    let prefix = raw[..pos].trim().trim_end_matches(['(', '.', ' ', '（']);
                    let tail = raw[pos + 4..].trim_start_matches([')', '）', '.', ' ', ',', ':']);
                    let title = tail
                        .split(". ")
                        .next()
                        .unwrap_or(tail)
                        .trim_end_matches('.');
                    (
                        prefix
                            .split(';')
                            .filter(|s| !s.is_empty())
                            .map(author)
                            .collect(),
                        title.to_owned(),
                    )
                } else {
                    (vec![], raw.lines().next().unwrap_or(raw).to_owned())
                };
            entries.push(preview(
                ReferenceInput {
                    title,
                    authors,
                    year: y,
                    raw_citation: raw.into(),
                    metadata_source: "plain-citation".into(),
                    parse_confidence: Some(0.3),
                    ..Default::default()
                },
                vec!["普通引用的标题、作者仅为候选，可能含期刊名或多位作者，请逐字段校对。".into()],
            ));
        }
        entries
    };
    if entries.is_empty() || entries.len() > 500 {
        return Err(Error::Validation(
            "未找到可导入条目，或超过单次 500 条限制".into(),
        ));
    }
    Ok(json!({"ok":true,"data":entries}))
}
