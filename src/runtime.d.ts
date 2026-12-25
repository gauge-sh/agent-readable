export type AskDiscoveryPlacement = 'header' | 'footer' | 'none';

export interface AskDiscoveryConfig {
  placement?: AskDiscoveryPlacement;
  text?: string;
  llms?: boolean;
}

export type AskDiscoveryOption = boolean | AskDiscoveryConfig;

export interface AskConfig {
  endpoint: string;
  path?: string;
  discovery?: AskDiscoveryOption;
}

export interface NormalizedAskDiscovery {
  readonly placement: AskDiscoveryPlacement;
  readonly text?: string;
  readonly llms: boolean;
}

export interface NormalizedAskConfig {
  readonly endpoint: string;
  readonly path: string;
  readonly discovery: NormalizedAskDiscovery;
}

export interface AskProxyOptions {
  fetch?: typeof fetch;
}

export interface InjectMarkdownOptions {
  header?: string;
  footer?: string;
  ask?: NormalizedAskConfig | null;
  origin?: string | null;
}

export interface UserAgentsConfig {
  /** Include the built-in Mintlify agent and AI crawler patterns, except training crawlers, and curl/. Defaults to true when using an object. */
  defaults?: boolean;
  /** Also match the built-in training crawlers, such as GPTBot, ClaudeBot and CCBot. Defaults to false. */
  training?: boolean;
  /** Additional literal User-Agent substring tokens to match (case-insensitive). */
  include?: readonly string[];
  /** Literal User-Agent substring tokens to exclude from matching (case-insensitive). */
  exclude?: readonly string[];
}

export type UserAgentsOption = boolean | readonly string[] | UserAgentsConfig;

export type MarkdownMatch = (pathname: string) => boolean;

export interface MarkdownTarget {
  pathname: string;
  searchParams: URLSearchParams;
  index: boolean;
}

export interface MarkdownContext extends MarkdownTarget {
  request: Request;
}

export interface MarkdownHeaderOptions {
  exclude?: readonly string[];
  userAgents?: UserAgentsOption;
  match?: MarkdownMatch;
  ask?: AskConfig;
}

export interface MarkdownRoutingOptions extends MarkdownHeaderOptions {
  index?: boolean;
}

export type MarkdownResolver = (
  context: MarkdownContext,
) => string | null | undefined | Promise<string | null | undefined>;

export type MarkdownCacheControl =
  | string
  | ((context: MarkdownContext) => string | null | undefined | Promise<string | null | undefined>);

export type MarkdownNotFound =
  | string
  | ((context: MarkdownContext) => string | Promise<string>);

export interface MarkdownHandlerOptions extends MarkdownHeaderOptions {
  /** Opt-in styled HTML for browser requests to .md URLs; raw Markdown otherwise. */
  browserView?: false | 'pretty-markdown';
  resolve: MarkdownResolver;
  index?: MarkdownResolver | false;
  attribution?: boolean;
  /** Optional trusted HTTP(S) origin for absolute canonical Link headers on Markdown responses. */
  origin?: string;
  cacheControl?: MarkdownCacheControl;
  notFound?: MarkdownNotFound;
  markdownHeader?: string;
  markdownFooter?: string;
}

export interface ResponseLike {
  headers: Headers;
  status?: number;
}

/** Explicit Markdown opt-in, with exact media types overriding wildcard ranges. */
export function prefersMarkdown(accept?: string): boolean;

/** Returns a page target, or null when the request belongs to the existing app. */
export function resolveMarkdownRequest(
  request: Request,
  options?: MarkdownRoutingOptions,
): MarkdownTarget | null;

/** HTTP discovery header value, retaining query-dependent page variants. */
export function markdownDiscovery(url: string | URL): string;

/** Merge Vary and alternate Markdown Link discovery headers onto an eligible HTML response. */
export function applyMarkdownHeaders<TResponse extends ResponseLike | null | undefined>(
  request: Request,
  response: TResponse,
  options?: MarkdownHeaderOptions,
): TResponse;

/** Create a framework-independent Web Request/Response Markdown handler. */
export function createMarkdownHandler(
  options: MarkdownHandlerOptions,
): (request: Request) => Promise<Response | null>;

/** Create a credential-stripping streaming Web Request/Response proxy for an NLWeb Ask endpoint. */
export function createAskProxy(
  ask: AskConfig,
  options?: AskProxyOptions,
): (request: Request) => Promise<Response | null>;

/** Inject optional header, footer, and Ask discovery copy while preserving YAML frontmatter. */
export function injectMarkdown(
  markdown: string,
  options?: InjectMarkdownOptions,
): string;
