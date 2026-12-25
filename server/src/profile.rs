//! Context profiles: what a Bot's harness loads on top of its instructions. Every call re-reads that prefix, so a Bot that never
//! edits files or uses an MCP server does not need their definitions in it. `full` is today's behaviour and the default.
//! Only the Claude adapter applies a profile (its own switches); a harness without such switches ignores it.
//! Measured (tools/claude-probe.py --extra): limiting the built-in tools alone made the first context bigger on a machine with
//! many MCP servers, since their definitions were then loaded in full. So a profile that limits tools always drops MCP too.

#[derive(Clone, Debug, PartialEq)]
pub struct Profile {
    /// Built-in tools the Bot may use. None = all of them.
    pub tools: Option<Vec<&'static str>>,
    /// Load the user's MCP servers.
    pub mcp: bool,
    /// Load skills and slash commands.
    pub skills: bool,
}

pub const NAMES: [&str; 4] = ["full", "developer", "coordinator", "chat"];

/// None for `full` and for a name nobody knows: no restriction.
pub fn get(name: &str) -> Option<Profile> {
    let p = |tools: &[&'static str], skills| Profile { tools: Some(tools.to_vec()), mcp: false, skills };
    match name {
        "developer" => Some(p(&["Bash", "Read", "Edit", "Write", "Glob", "Grep", "WebFetch", "WebSearch", "Agent"], true)),
        "coordinator" => Some(p(&["Bash", "Read", "Glob", "Grep"], false)),
        "chat" => Some(p(&["Bash", "Read", "WebFetch", "WebSearch"], false)),
        _ => None,
    }
}

/// A line for the Bot's instructions, so it says so instead of looking for a way around a missing tool.
pub fn note(p: &Profile) -> String {
    match &p.tools {
        Some(t) => format!(
            "- Your tools are limited to: {}. Nothing else is available to you. If a job needs another tool, say so in your reply and stop; don't look for a way around it.\n",
            t.join(", ")
        ),
        None => String::new(),
    }
}

/// The same for a Bot whose connectors are off.
pub const NO_CONNECTORS: &str = "- The user's connectors (apps linked to their AI account, like email, calendar or home) are off for you. If a job needs one, say so in your reply; don't look for a way around it.\n";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_and_unknown_names_restrict_nothing_and_limited_ones_drop_mcp() {
        assert!(get("full").is_none() && get("nonsense").is_none());
        for n in NAMES.iter().filter(|n| **n != "full") {
            let p = get(n).unwrap();
            assert!(p.tools.is_some() && !p.mcp, "{n}");
            assert!(p.tools.unwrap().contains(&"Bash"), "{n}: botctl runs through Bash");
        }
        // Its sub-agents get no tool outside this list. With Agent, Claude Code gives WebFetch to them only.
        assert!(get("developer").unwrap().tools.unwrap().contains(&"Agent"));
    }
}
