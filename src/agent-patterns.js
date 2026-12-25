// Generated from @mintlify/agent-traffic 0.1.0 (MIT). See agent-patterns.LICENSE.
// Regenerate with: node scripts/generate-agent-patterns.js
export const patterns = Object.fromEntries(Object.entries({
  "agent": {
    "source": "(?:^Claude-User \\(claude-code\\/(?:[\\d.]+))|(?:^claude-code\\/(?:[\\d.]+))|(?:\\bGitHubCopilot[\\w-]*)|(?:\\bOpenCode-User\\/)|(?:^opencode[/-])|(?:\\bGoogleAgent-URLContext\\b)|(?:\\bGoogle-Jetski-Antigravity\\b)|(?:\\bZCode-WebFetch\\/)|(?:^deepseek-harness\\/)|(?:\\bChatGPT-User\\/)|(?:compatible; Claude-User\\/)|(?:^Claude-User$)|(?:\\bClaude-Web\\b)|(?:\\bPerplexity-User\\/)|(?:\\bPerplexityUser\\/)|(?:\\bMistralAI-User\\/)|(?:\\bDuckAssistBot\\/)|(?:\\bGoogle-NotebookLM\\b)|(?:\\bGoogle-Agent\\b)|(?:\\bExaUser\\/)|(?:\\bgrok-agent\\/)|(?:\\bmeta-externalfetcher\\/)|(?:^amazon-Quick-on-behalf-of-(?:[\\w-]+))|(?:\\bAmazon-Bedrock-AgentCore-Browser\\b)|(?:^MiniMaxAgent\\b)|(?:^Cursor\\/(?:[\\d.]+) \\()|(?:\\bCursor\\/(?:[\\d.]+) Chrome\\/[\\d.]+ Electron\\/)|(?:^qodercli(cn)?\\/(?:[\\d.]+))|(?:^KiroServer\\/)|(?:^Augment-WebFetch\\/)|(?:^QwenCode\\/(?:[\\d.]+))|(?:\\bShap-User\\/)|(?:\\bKimi-User\\/)|(?:\\bLiner-User\\/)|(?:\\bGemini-Deep-Research\\b)|(?:\\bAmzn-User\\/)|(?:^kagi-fetcher\\b)|(?:^Mozilla-Tabstack\\/)",
    "flags": "i"
  },
  "ai-crawler": {
    "source": "(?:\\bOAI-SearchBot/)|(?:\\bClaude-SearchBot/)|(?:\\bPerplexityBot/)|(?:\\bExaSearchBot/)|(?:\\bShapBot/)|(?:\\bYouBot\\b)|(?:^amazon-bedrock-knowledgebase-on-behalf-of-(?:[\\w-]+))|(?:^amazon-kendra\\b)|(?:\\bGoogle-CloudVertexBot\\b)|(?:\\bKimi-SearchBot/)|(?:\\bMistralAI-Index/)|(?:\\bLinerBot/)|(?:\\bAmzn-SearchBot/)|(?:\\bPhindBot\\b)|(?:\\bLinkupBot/)|(?:\\bTavilyBot\\b)|(?:^Context7-Crawler/)|(?:\\bFirecrawlAgent\\b)|(?:^Cloudflare-(AutoRAG|AI-Search)\\b)|(?:\\bAzureAI-SearchBot/)|(?:^amazon-QBusiness\\b)|(?:\\batlassian-bot\\b)",
    "flags": "i"
  },
  "training-crawler": {
    "source": "(?:\\bGPTBot/)|(?:\\bClaudeBot/)|(?:^claudebot$)|(?:^anthropic-ai$)|(?:\\bmeta-externalagent/)|(?:\\bBytespider\\b)|(?:\\bCCBot/)|(?:\\bcohere-ai\\b)|(?:\\bcohere-training-data-crawler\\b)|(?:\\bAmazonbot/)|(?:\\bGoogleOther\\b)|(?:\\bElevenlabsCrawler/)|(?:\\bKimiBot/)|(?:\\bMistralAI-Training/)|(?:\\bFacebookBot/)|(?:\\bAi2Bot(-Dolma)?\\b)|(?:^ClueWeb-Crawler/)|(?:\\bTimpibot/)|(?:^ICC-Crawler/)|(?:\\bVelenPublicWebCrawler\\b)|(?:\\bDiffbot/)|(?:\\bimg2(dataset|downloader)\\b)|(?:\\blaion-huggingface-processor\\b)|(?:^webzio-extended\\b)|(?:\\bImagesiftBot\\b)|(?:\\bSBIntuitionsBot/)",
    "flags": "i"
  }
}).map(([key, { source, flags }]) => [key, new RegExp(source, flags)]));
