use crate::{Error, Result};
use kurbo::{Affine, BezPath, PathEl, Shape};
pub(crate) fn parse(path: &str) -> Result<BezPath> {
    if path.len() > 1_000_000
        || !path.chars().all(|c| {
            c.is_ascii_digit()
                || c.is_ascii_whitespace()
                || "MmLlHhVvCcSsQqTtAaZz.,-+eE".contains(c)
        })
    {
        return Err(Error::Validation("无效 SVG path".into()));
    }
    if path.trim().is_empty() {
        return Ok(BezPath::new());
    }
    let shape =
        BezPath::from_svg(path).map_err(|_| Error::Validation("区域轮廓语法无效".into()))?;
    let b = shape.control_box();
    if !shape.is_finite()
        || shape.elements().len() > 50_000
        || [b.x0, b.y0, b.x1, b.y1].iter().any(|v| v.abs() >= 1e7)
    {
        return Err(Error::Validation("区域轮廓超出范围".into()));
    }
    Ok(shape)
}
pub(crate) fn translated(path: &str, dx: f64, dy: f64) -> Result<String> {
    let mut shape = parse(path)?;
    shape.apply_affine(Affine::translate((dx, dy)));
    let value = shape.to_svg();
    parse(&value)?;
    Ok(value)
}
pub(crate) fn inside(shape: &BezPath, x: f64, y: f64) -> bool {
    // Stored geometry uses evenodd; holes do not count as members.
    shape.winding(kurbo::Point::new(x, y)) % 2 != 0
}

// Paper.js exports non-intersecting closed contours. Nesting parity distinguishes
// holes from separate filled components; an island inside a hole is separate too.
pub(crate) fn components(path: &str) -> Result<Vec<BezPath>> {
    let shape = parse(path)?;
    let mut contours = Vec::<BezPath>::new();
    let mut current = BezPath::new();
    for el in shape.elements() {
        if matches!(el, PathEl::MoveTo(_)) && !current.elements().is_empty() {
            contours.push(current);
            current = BezPath::new();
        }
        current.push(*el);
    }
    if !current.elements().is_empty() {
        contours.push(current);
    }
    if contours.len() > 256 {
        return Err(Error::Validation("区域轮廓过于复杂，请减少轮廓数量".into()));
    }
    contours.retain(|p| p.area().abs() > 0.000001);
    let parents: Vec<Option<usize>> = contours
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let PathEl::MoveTo(point) = p.elements()[0] else {
                return None;
            };
            contours
                .iter()
                .enumerate()
                .filter(|(j, q)| {
                    *j != i && q.area().abs() > p.area().abs() && q.winding(point) % 2 != 0
                })
                .min_by(|a, b| a.1.area().abs().total_cmp(&b.1.area().abs()))
                .map(|(j, _)| j)
        })
        .collect();
    let depth = |mut i: usize| {
        let mut n = 0;
        while let Some(j) = parents[i] {
            n += 1;
            i = j;
        }
        n
    };
    let mut groups = Vec::new();
    for (i, p) in contours.iter().enumerate() {
        if depth(i) % 2 != 0 {
            continue;
        }
        let mut group = p.clone();
        for (j, hole) in contours.iter().enumerate() {
            if parents[j] == Some(i) {
                group.extend(hole.elements().iter().copied());
            }
        }
        groups.push(group);
    }
    Ok(groups)
}

pub(crate) fn validate_connected(path: &str) -> Result<()> {
    let shape = parse(path)?;
    if !path.trim().is_empty()
        && (components(path)?.len() != 1
            || !matches!(shape.elements().last(), Some(PathEl::ClosePath)))
    {
        return Err(Error::Validation(
            "区域必须保持连通；请从现有区域向外扩展，擦除时不要切成分离的小块".into(),
        ));
    }
    Ok(())
}

pub(crate) fn repair_legacy(db: &rusqlite::Connection) -> Result<()> {
    let rows = db
        .prepare("SELECT id,path,revision FROM regions")?
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let before = crate::history::capture(db)?;
    let mut repaired = Vec::new();
    for (id, path, _) in rows {
        let groups = components(&path)?;
        if groups.len() < 2 {
            continue;
        }
        let largest = groups
            .iter()
            .max_by(|a, b| a.area().abs().total_cmp(&b.area().abs()))
            .unwrap();
        db.execute(
            "UPDATE regions SET path=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
            rusqlite::params![largest.to_svg(), id],
        )?;
        repaired.push(id);
    }
    if !repaired.is_empty() {
        let id = uuid::Uuid::new_v4().to_string();
        crate::store::record(
            db,
            &id,
            "user",
            "regions",
            "repair_regions",
            "{}",
            None,
            serde_json::json!({"repaired_region_ids":repaired}),
            1,
        )?;
        crate::history::commit(db, &id, "repair_regions", before)?;
    }
    Ok(())
}
