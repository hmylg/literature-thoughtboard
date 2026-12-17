//! Deterministic placement of new cards only. Existing geometry is never moved.
use crate::{Error, Result};
use kurbo::Shape;
use rusqlite::Connection;

pub(super) fn position(
    db: &Connection,
    board: &str,
    explicit: (Option<f64>, Option<f64>),
    near_region: Option<&str>,
    view: Option<[f64; 4]>,
    width: f64,
    height: f64,
) -> Result<(f64, f64)> {
    if ![width, height]
        .iter()
        .all(|v| v.is_finite() && v.abs() < 1e7)
        || width < 200.
        || height < 140.
    {
        return Err(Error::Validation("卡片尺寸无效".into()));
    }
    if view.is_some() && (near_region.is_some() || explicit != (None, None)) {
        return Err(Error::Validation("不能同时指定视口和固定位置".into()));
    }
    match explicit {
        (Some(x), Some(y)) if near_region.is_none() => return Ok((x, y)),
        (None, None) => (),
        _ => {
            return Err(Error::Validation(
                "x/y 必须同时提供，且不能与 near_region_id 同用".into(),
            ));
        }
    }
    let gap = 32.;
    let cards = db
        .prepare("SELECT x,y,width,height FROM cards WHERE board_id=?")?
        .query_map([board], |r| {
            Ok((
                r.get::<_, f64>(0)?,
                r.get::<_, f64>(1)?,
                r.get::<_, f64>(2)?,
                r.get::<_, f64>(3)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    if let Some([left, top, w, h]) = view {
        if w <= 0.
            || h <= 0.
            || ![left, top, w, h]
                .iter()
                .all(|v| v.is_finite() && v.abs() < 1e7)
        {
            return Err(Error::Validation("画布视口无效".into()));
        }
        // Check the centre, then successively wider rings. Prefer fully visible
        // slots, even on a narrow split screen. Never move an existing note.
        let (x0, y0) = (left + (w - width) / 2., top + (h - height) / 2.);
        let free = |x: f64, y: f64| {
            cards.iter().all(|(cx, cy, cw, ch)| {
                x + width + gap <= *cx
                    || cx + cw + gap <= x
                    || y + height + gap <= *cy
                    || cy + ch + gap <= y
            })
        };
        let mut nearest = None;
        for ring in 0_i32..=100 {
            for dy in -ring..=ring {
                for dx in -ring..=ring {
                    if dx.abs().max(dy.abs()) != ring {
                        continue;
                    }
                    let x = x0 + f64::from(dx) * (width + gap);
                    let y = y0 + f64::from(dy) * (height + gap);
                    let distance = dx * dx + dy * dy;
                    if free(x, y) {
                        if x >= left && y >= top && x + width <= left + w && y + height <= top + h {
                            return Ok((x, y));
                        }
                        if nearest.is_none_or(|(d, _, _)| distance < d) {
                            nearest = Some((distance, x, y));
                        }
                    }
                }
            }
            if let Some((_, x, y)) = nearest
                && (f64::from(ring + 1) * (width + gap) > w / 2.
                    && f64::from(ring + 1) * (height + gap) > h / 2.
                    || ring >= 12)
            {
                return Ok((x, y));
            }
        }
        return Err(Error::Validation("附近没有可用位置，请双击空白处".into()));
    }
    let (origin_x, origin_y) = if let Some(region) = near_region {
        let (owner, path): (String, String) = db.query_row(
            "SELECT board_id,path FROM regions WHERE id=?",
            [region],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if owner != board {
            return Err(Error::Validation("布局区域必须属于目标画板".into()));
        }
        let bounds = crate::geometry::parse(&path)?.bounding_box();
        (bounds.x1 + gap, bounds.y0)
    } else {
        // Start at the top-left of existing content so new cards land to its
        // right or below it, never above/left where the user is not looking.
        cards
            .iter()
            .fold(None, |acc: Option<(f64, f64)>, (x, y, _, _)| {
                Some(acc.map_or((*x, *y), |(ax, ay)| (ax.min(*x), ay.min(*y))))
            })
            .unwrap_or((0., 0.))
    };
    // Expanding quarter-rings grow only rightwards and downwards from the
    // origin, so the first free slot is the nearest one right of / below it.
    // Every check sees earlier inserts in the same transaction/batch.
    for ring in 0_i32..=200 {
        for row in 0..=ring {
            for column in 0..=ring {
                if row.abs().max(column.abs()) != ring {
                    continue;
                }
                let x = origin_x + f64::from(column) * (width + gap);
                let y = origin_y + f64::from(row) * (height + gap);
                if x.abs() >= 1e7 || y.abs() >= 1e7 {
                    continue;
                }
                if cards.iter().all(|(cx, cy, cw, ch)| {
                    x + width + gap <= *cx
                        || cx + cw + gap <= x
                        || y + height + gap <= *cy
                        || cy + ch + gap <= y
                }) {
                    return Ok((x, y));
                }
            }
        }
    }
    Err(Error::Validation("附近没有可用位置；请明确指定 x/y".into()))
}
