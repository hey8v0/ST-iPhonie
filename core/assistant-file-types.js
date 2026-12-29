// Lightweight attachment file-type constants shared by UI file pickers (chat & assistant) so opening Chat or
// Assistant does not statically pull assistant-files.js -> core/assistant.js -> core/memory.js.
export const ASSISTANT_FILE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,.txt,.md,.markdown,.json,.csv,.tsv,.xml,.html,.css,.js,.ts,.py,.yaml,.yml,.log,.pdf,.docx,.doc';
export const ASSISTANT_TEXT_EXTENSION = /\.(?:txt|md|markdown|json|csv|tsv|xml|html?|css|[cm]?js|tsx?|jsx|py|ya?ml|log|ini|toml|sql|sh|bat|c|cpp|h|java|rs|go)$/i;
