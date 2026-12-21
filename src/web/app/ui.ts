/** Small utility bundles shared by several screens. */
export const META_ITEM = "inline-flex max-w-full items-center text-fg-muted [overflow-wrap:anywhere] [&_.icon]:size-[0.88rem] [&_.icon]:text-fg-faint [&_.icon.tiny]:size-[0.85em]";
/** Size variants are separate so they never compete in the utilities layer. */
export const META_TEXT = "gap-[0.32rem] text-[0.8125rem]";
export const META_TEXT_SM = "gap-[0.32rem] text-[0.8125rem]";
export const META_MONO = "gap-[0.3rem] font-mono text-[0.8125rem]";
export const META_LABEL = "rounded-[0.25rem] border border-line px-[0.24rem] font-sans text-[0.8125rem] font-medium text-fg-faint";

export const PICKER_ITEM = "flex gap-[0.35rem]";
export const PICKER_ROW = "flex min-h-12 w-full min-w-0 flex-1 cursor-pointer items-center justify-between gap-3 rounded-(--radius) border border-line bg-surface-2 px-[0.85rem] py-2 text-left text-fg enabled:hover:border-line-strong enabled:hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-55 aria-pressed:border-[color-mix(in_srgb,var(--accent)_60%,var(--border))] [&>span]:min-w-0 [&_strong]:block [&_strong]:truncate [&_strong]:text-[0.9rem] [&_small]:block [&_small]:truncate [&_small]:text-[0.8125rem] [&_small]:text-fg-faint enabled:hover:[&_small]:text-fg-muted";
export const PICKER_NEW = "grid w-12 flex-none cursor-pointer place-items-center rounded-(--radius) border border-line bg-surface-2 text-fg-muted enabled:hover:border-line-strong enabled:hover:text-fg";
export const PICKER_EMPTY = "flex items-center gap-2 px-1 py-[0.9rem] text-[0.85rem] text-fg-muted";
