//! Text-only mutations of saved Lexical content. No reconstruction from the
//! plain-text projection: images and all untouched node properties survive.
use crate::{CardTextEdit, Error, Result};
use serde_json::Value;

#[derive(Default)]
struct Run {
    nodes: Vec<(Vec<usize>, String)>,
    text: String,
}

fn runs(node: &Value, path: &mut Vec<usize>, output: &mut Vec<Run>) {
    let Some(children) = node["children"].as_array() else {
        return;
    };
    let mut run = Run::default();
    for (index, child) in children.iter().enumerate() {
        path.push(index);
        if child["type"] == "text" {
            if let Some(text) = child["text"].as_str() {
                run.text.push_str(text);
                run.nodes.push((path.clone(), text.into()));
            }
        } else {
            if !run.nodes.is_empty() {
                output.push(std::mem::take(&mut run));
            }
            runs(child, path, output);
        }
        path.pop();
    }
    if !run.nodes.is_empty() {
        output.push(run);
    }
}

pub(super) fn edit(content: &mut Value, edits: Vec<CardTextEdit>) -> Result<()> {
    if edits.is_empty() || edits.len() > 50 || serde_json::to_vec(&edits)?.len() > 1_000_000 {
        return Err(Error::Validation("文字编辑需要 1–50 步且小于 1 MB".into()));
    }
    for edit in edits {
        match edit {
            CardTextEdit::AppendParagraph { text } => {
                if text.is_empty() {
                    return Err(Error::Validation("追加段落不能为空".into()));
                }
                let paragraph = crate::text_content(&text)["root"]["children"][0].clone();
                content["root"]["children"]
                    .as_array_mut()
                    .ok_or_else(|| Error::Validation("正文格式无效".into()))?
                    .push(paragraph);
            }
            CardTextEdit::ReplaceUnique { find, replace } => {
                if find.is_empty() {
                    return Err(Error::Validation("查找文字不能为空".into()));
                }
                let mut all = Vec::new();
                runs(&content["root"], &mut Vec::new(), &mut all);
                let mut found = None;
                for (run_index, run) in all.iter().enumerate() {
                    // Include overlapping occurrences: “aa” in “aaa” is ambiguous.
                    for (offset, _) in run.text.char_indices() {
                        if run.text[offset..].starts_with(&find) {
                            if found.is_some() {
                                return Err(Error::Validation(
                                    "查找文字匹配多处；请提供更完整且唯一的文字".into(),
                                ));
                            }
                            found = Some((run_index, offset));
                        }
                    }
                }
                let (run_index, start) = found.ok_or_else(|| {
                    Error::Validation("未找到唯一连续文字；不能跨段落、换行节点或图片匹配".into())
                })?;
                let end = start + find.len();
                let mut cursor = 0;
                let mut inserted = false;
                for (path, text) in &all[run_index].nodes {
                    let node_end = cursor + text.len();
                    if cursor < end && node_end > start {
                        let from = start.saturating_sub(cursor);
                        let to = (end - cursor).min(text.len());
                        let mut updated = text[..from].to_owned();
                        if !inserted {
                            updated.push_str(&replace);
                            inserted = true;
                        }
                        updated.push_str(&text[to..]);
                        let mut node = &mut content["root"];
                        for index in path {
                            node = &mut node["children"][*index];
                        }
                        node["text"] = Value::String(updated);
                    }
                    cursor = node_end;
                }
            }
        }
    }
    Ok(())
}
