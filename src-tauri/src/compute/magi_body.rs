use super::{header, Request, StatusCode, Value};

/// Accept the original three fields and the optional, closed v1 render settings.
pub(super) async fn magi_body(req: Request) -> Result<Value, StatusCode> {
    if req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.split(';').next())
        != Some("application/json")
    {
        return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }
    let bytes = axum::body::to_bytes(req.into_body(), 45 * 1024 * 1024)
        .await
        .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?;
    let body: Value = serde_json::from_slice(&bytes).map_err(|_| StatusCode::BAD_REQUEST)?;
    let fields = body.as_object().ok_or(StatusCode::BAD_REQUEST)?;
    if fields.len() != 3 + usize::from(fields.contains_key("settings")) + usize::from(fields.contains_key("media"))
        || !body["prompt"].as_str().is_some_and(|p| {
            !p.trim().is_empty()
                && p.trim().chars().count() <= 1200
                && !p
                    .trim()
                    .chars()
                    .any(|c| (c as u32) < 32 && !matches!(c, '\n' | '\r' | '\t'))
        })
        || !body["request"].as_str().is_some_and(|v| {
            v.len() == 32 && v.bytes().all(|c| matches!(c,b'0'..=b'9'|b'a'..=b'f'))
        })
        || !body["seed"].as_u64().is_some_and(|n| n <= 2147483647)
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    if let Some(opts) = fields.get("settings") {
        let int = |k: &str| opts[k].as_u64().unwrap_or(0);
        let (w, h) = (int("width"), int("height"));
        let speed = opts.get("dmd2");
        if opts.as_object().map(|m| m.len()) != Some(8+usize::from(speed.is_some())+usize::from(opts.get("attention").is_some()))
            || opts.get("attention").is_some_and(|a| !matches!(a.as_str(),Some("native"|"sage"|"sol"|"hybrid")) || (a!="native" && opts["spark"]==true))
            || speed.is_some_and(|v|!v.is_boolean())
            || !(192..=1280).contains(&w)
            || !(192..=1280).contains(&h)
            || w % 16 != 0
            || h % 16 != 0
            || w * h > 1280 * 720
            || !(1..=10).contains(&int("seconds"))
            || !(1..=32).contains(&int("steps"))
            || !opts["fps"].as_f64().is_some_and(|v| v == 12.5 || v == 20.0 || v == 25.0)
            || !opts["spark"].is_boolean()
            || !["shift", "audioShift"]
                .iter()
                .all(|k| opts[*k].as_f64().is_some_and(|n| (0.1..=20.).contains(&n)))
        {
            return Err(StatusCode::UNPROCESSABLE_ENTITY);
        }
    }
    if let Some(media) = fields.get("media") {
        let items = media.as_array().ok_or(StatusCode::BAD_REQUEST)?;
        if items.is_empty() || items.len()>20 { return Err(StatusCode::BAD_REQUEST); }
        let mut counts=[0usize;4];
        let mut total=0;
        for asset in items {
            let idx=match asset["kind"].as_str() {
                Some("first")=>0, Some("image")=>1, Some("video")=>2, Some("audio")=>3,
                _=>return Err(StatusCode::BAD_REQUEST),
            };
            counts[idx]+=1;
            let data=asset["data"].as_str().ok_or(StatusCode::BAD_REQUEST)?;
            if counts[idx]>[1,10,5,5][idx] || asset.as_object().map(|o|o.len())!=Some(2)
                || data.is_empty() || data.len()%4!=0 || !data.bytes().all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b)) {
                return Err(StatusCode::BAD_REQUEST);
            }
            total+=data.len()/4*3-data.chars().rev().take(2).take_while(|c|*c=='=').count();
        }
        if total>32*1024*1024 {return Err(StatusCode::PAYLOAD_TOO_LARGE);}
    } else if bytes.len()>16384 {return Err(StatusCode::PAYLOAD_TOO_LARGE);}
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use serde_json::json;
    async fn parse(body: &Value) -> Result<Value, StatusCode> {
        magi_body(
            Request::post("/magi2/render")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
    }
    #[tokio::test]
    async fn legacy_and_professional_payloads_survive_desktop_forwarding() {
        let mut body =
            json!({"prompt":"船".repeat(580),"seed":2147483647,"request":"a".repeat(32)});
        assert_eq!(parse(&body).await.unwrap(), body);
        body["settings"] = json!({"width":896,"height":512,"seconds":10,"fps":25,"steps":16,"shift":7,"audioShift":3,"spark":true});
        assert_eq!(parse(&body).await.unwrap(), body);
        body["settings"]["attention"]=json!("hybrid");
        assert!(parse(&body).await.is_err());
        body["settings"]["spark"]=json!(false);
        assert_eq!(parse(&body).await.unwrap(),body);
        body["settings"]["attention"]=json!("invalid");
        assert!(parse(&body).await.is_err());
        body["settings"]["attention"]=json!("native");
        body["settings"]["fps"] = json!(20);
        body["settings"]["dmd2"] = json!(true);
        assert_eq!(parse(&body).await.unwrap(), body);
        body["settings"]["dmd2"] = json!("unsafe");
        assert!(parse(&body).await.is_err());
        body["settings"]["dmd2"] = json!(false);
        body["settings"]["fps"] = json!(12.5);
        body["seed"] = json!(0);
        assert_eq!(parse(&body).await.unwrap(), body);
        for (k, v) in [
            ("width", json!(897)),
            ("seconds", json!(11)),
            ("steps", json!(0)),
            ("spark", json!(1)),
            ("path", json!("out")),
            ("fps", json!(24)),
        ] {
            let mut bad = body.clone();
            bad["settings"][k] = v;
            assert_eq!(
                parse(&bad).await.unwrap_err(),
                StatusCode::UNPROCESSABLE_ENTITY
            );
        }
        body["extra"] = json!("x");
        assert_eq!(parse(&body).await.unwrap_err(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn media_bridge_validates_roles_count_and_data() {
        let mut body=json!({"prompt":"@Image1","request":"a".repeat(32),"seed":1,
            "media":[{"kind":"image","data":"AAAA".repeat(5000)},{"kind":"first","data":"AA=="}]});
        assert_eq!(parse(&body).await.unwrap(),body);
        for bad in [json!([]),json!([{"kind":"file","data":"AAAA"}]),
            json!([{"kind":"first","data":"AAAA"},{"kind":"first","data":"AAAA"}]),
            json!([{"kind":"video","data":"AAAA","path":"bad"}]),json!([{"kind":"audio","data":"!"}])] {
            body["media"]=bad;
            assert!(parse(&body).await.is_err());
        }
    }
}
