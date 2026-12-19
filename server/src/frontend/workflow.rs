use super::*;
use axum::http::Method;
use std::collections::BTreeMap;

#[derive(Deserialize)]
struct Step {
    bot: Option<String>,
    instruction: String,
    after: Option<usize>,
}

#[derive(Deserialize)]
pub struct Plan {
    client: String,
    project: String,
    bots: Vec<String>,
    steps: Vec<Step>,
    #[serde(default)]
    memory: String,
}

pub async fn run(
    State(app): State<AppState>,
    Extension(user): Extension<User>,
    headers: HeaderMap,
    Json(plan): Json<Plan>,
) -> Res {
    if !user.0 || !crate::login::same_origin(&Method::POST, &headers) {
        return Err(crate::forbidden());
    }
    if plan.client.len() != 32
        || !plan.client.bytes().all(|b| b.is_ascii_hexdigit())
        || plan.project.trim().is_empty()
        || plan.project.chars().count() > 60
        || plan.memory.chars().count() > 8000
        || !(1..=16).contains(&plan.steps.len())
        || !(1..=100).contains(&plan.bots.len())
    {
        return Err(bad("Invalid workflow"));
    }
    let bots = app.db.bots();
    let lead = bots
        .iter()
        .find(|b| b.primary)
        .ok_or_else(|| bad("Missing lead Bot"))?;
    let mut load = BTreeMap::new();
    for b in bots
        .iter()
        .filter(|b| !b.primary && !b.hidden && plan.bots.contains(&b.id))
    {
        load.insert(
            b.id.clone(),
            app.bot_view(b)["active"].as_u64().unwrap_or_default(),
        );
    }
    if load.is_empty() {
        return Err(bad("Choose at least one visible worker Bot"));
    }
    let mut tasks = vec![];
    for (index, step) in plan.steps.into_iter().enumerate() {
        let mut instruction = step.instruction.trim().to_owned();
        if instruction.is_empty()
            || instruction.chars().count() > 8000
            || step.after.is_some_and(|i| i >= index)
        {
            return Err(bad(
                "Each step needs instructions and can only follow an earlier step",
            ));
        }
        let bot = step
            .bot
            .unwrap_or_else(|| load.iter().min_by_key(|(_, n)| **n).unwrap().0.clone());
        *load
            .get_mut(&bot)
            .ok_or_else(|| bad("Choose an available project member"))? += 1;
        if !plan.memory.trim().is_empty() {
            instruction.push_str("\n\nProject notes\n");
            instruction.push_str(&plan.memory);
        }
        tasks.push((bot, instruction, step.after));
    }
    let (ids, new) = app
        .db
        .workflow(
            &plan.client,
            &lead.id,
            &plan.project,
            &app.task_dirs(),
            &tasks,
        )
        .map_err(|_| bad("Cannot queue workflow"))?;
    if new {
        for id in &ids {
            app.push_task(*id);
        }
        app.schedule();
    }
    Ok(Json(json!({"tasks":ids})))
}
