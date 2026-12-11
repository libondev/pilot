---
name: learn
description: Turn what this session taught into a reusable skill or rule, proposed before it is written
---

Reflect on the conversation so far and capture what it taught as a reusable skill or rule.

1. Find the lesson. Look for the user's corrections ("no", "instead", "that failed"), the attempts that did not work, and the step, flag or file that finally made it work. Name the pivotal change and its root cause in one sentence. A general best practice that this session did not exercise is not a lesson.

2. Classify before writing.
   - Rule: a constraint that must hold every turn, fits in one or two sentences, and does not depend on a task triggering it.
   - Skill: a procedure a future agent loads when a matching task appears: ordered steps, exact commands, flags, paths, pitfalls and a way to verify the result.
   If neither fits, say what you considered and why it is not reusable, then stop. Do not force a skill out of a one-line constraint, or a rule out of a procedure.

3. Pick the target. A rule belongs in the workspace `AGENTS.md` that already governs this area, or a new one at the root the work happened in. A workspace-specific skill goes to `<root>/.agents/skills/<name>/SKILL.md`; a cross-project skill goes to `.agents/skills/<name>/SKILL.md` under the home directory. A cross-project rule may only go into a global instruction file that is already present in this prompt; if none is, say so in the proposal instead of creating a file nothing discovers. Read every file you intend to edit before proposing.

4. Update before creating. If an existing rule or skill covers the lesson but failed, was outdated or missed this case, propose a targeted edit that keeps its scope instead of a duplicate. Propose a new skill name only when no existing one owns the procedure: lowercase kebab-case, at most 64 characters, matching its directory, and not colliding with another skill or a `/` command.

5. Propose, then stop. Do not create or edit any file yet. Show the user:
   - the lesson and the evidence from this conversation;
   - rule or skill, and why the other one does not fit;
   - the target path, and whether it is a create or an update;
   - for a rule: the section it will join and the exact diff, plus roughly how many tokens it adds to every prompt;
   - for a skill: the frontmatter and the complete body, or the exact diff, and the phrases that should trigger it.
   A skill's description is the only text a future agent sees before loading the file: keep it one sentence under 160 characters, saying when to use the skill rather than what it contains. A rule reads as one instruction, not a story. Keep only what this session proved, and name the check that confirms it worked.
   Ask for approval, then stop. Apply in the same turn only when the user already said so, for example "just write it".

6. On approval, edit only the target. For `AGENTS.md`, insert into the section that already fits instead of rewriting the file. Read it back and verify: for a skill, the frontmatter parses, the name matches its directory, and every referenced path exists; for a rule, it sits under the heading you proposed and does not contradict an existing rule. Never put secrets, tokens or personal data in a file. Report the path; a new conversation will discover the skill or rule, and no index needs updating.

Focus: ${ARGUMENTS:-reflect on the whole session}
