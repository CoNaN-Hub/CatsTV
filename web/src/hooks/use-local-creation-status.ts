import { useQuery } from "@tanstack/react-query";
import { getLocalCreationStatus, type LocalCreationStatusProvider } from "@/services/api/local-creation";
import { ApiError } from "@/services/api/request";

export const localCreationStatusKey = (provider: LocalCreationStatusProvider) => ["local-creation-status", provider] as const;

export function localCreationStatusOptions(provider: LocalCreationStatusProvider, enabled = true) {
    const browser = provider === "google-flow" || provider === "gemini-web";
    return {
        queryKey: localCreationStatusKey(provider),
        queryFn: ({ signal }: { signal: AbortSignal }) => getLocalCreationStatus(provider, signal),
        staleTime: browser ? 3000 : 60_000,
        refetchInterval: ({ state }: { state: { error: unknown } }) => browser ||
            (state.error instanceof ApiError && (state.error.status === undefined || state.error.status >= 500)) ? 5000 : false,
        retry: false,
        refetchOnWindowFocus: false,
        enabled,
    };
}

export function useLocalCreationStatus(provider: LocalCreationStatusProvider, enabled = true) {
    return useQuery(localCreationStatusOptions(provider, enabled));
}
