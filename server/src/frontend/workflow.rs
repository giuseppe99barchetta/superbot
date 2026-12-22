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
    /// Its id: its Bots do the steps, and its notes reach them as every run of the project gets them.
    project: String,
    steps: Vec<Step>,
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
        || !(1..=16).contains(&plan.steps.len())
    {
        return Err(bad("Invalid workflow"));
    }
    let project = app
        .db
        .project(&plan.project)
        .map_err(|_| bad("Cannot read the project"))?
        .filter(|p| p.archived_at.is_none())
        .ok_or_else(|| bad("That project is archived or no longer there"))?;
    let bots = app.db.bots();
    let lead = bots
        .iter()
        .find(|b| b.primary)
        .ok_or_else(|| bad("Missing lead Bot"))?;
    let mut load = BTreeMap::new();
    for b in bots
        .iter()
        .filter(|b| !b.primary && !b.hidden && project.bots.contains(&b.id))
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
        let instruction = step.instruction.trim().to_owned();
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
        tasks.push((bot, instruction, step.after));
    }
    let (ids, new) = app
        .db
        .workflow(
            &plan.client,
            &lead.id,
            &project,
            &app.task_dirs(),
            &tasks,
        )
        .map_err(|_| bad("Cannot queue workflow"))?;
    if new {
        for id in &ids {
            app.push_task(*id);
        }
        app.push_projects();
        app.schedule();
    }
    Ok(Json(json!({"tasks":ids})))
}
