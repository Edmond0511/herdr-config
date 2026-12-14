export default {
  id: "claude-code",
  label: "Claude Code",
  images: "mention",
  mirror: true,
  prompt: {},
  modes: { default: "Ask before edits", acceptEdits: "Accept edits", plan: "Plan mode", auto: "Auto mode", bypassPermissions: "Bypass permissions", dontAsk: "Don't ask" },
  models: [
    { id: "claude-opus-5-5", alias: "opus", name: "Opus 5.5", window: 1000000 },
    { id: "claude-sonnet-5-5", alias: "sonnet", name: "Sonnet 5.5" },
    { id: "claude-haiku-5-5", alias: "haiku", name: "Haiku 5.5" },
    { id: "claude-fable-5-2", alias: "fable", name: "Fable 5.2" },
  ],
  efforts: ["low", "medium", "high", "xhigh", "max"],
  switching: {
    model: "/model {model}", effort: "/effort {effort}", nextMode: ["shift+tab"],
    screenMode: {
      pattern: "(auto mode|manual mode|accept edits|plan mode|bypass permissions) on",
      names: { "auto mode": "Auto mode", "manual mode": "Ask before edits", "accept edits": "Accept edits", "plan mode": "Plan mode", "bypass permissions": "Bypass permissions" },
    },
  },
  // Claude Code's chord for delivering queued prompts now instead of when the turn ends.
  sendQueued: ["ctrl+x", "ctrl+s"],
  box: { style: "mark", mark: "❯", stopAtBlank: false },
  skills: { triggers: ["/"], invoke: "/", user: ["~/.claude/skills"], project: [".claude/skills"], skip: ["synced"] },
  // The `@` file menu: picks go in as `@path` mentions, which Claude Code reads.
  files: "mention",
  reader: "claude-code",
};
