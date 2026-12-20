import { useQuery } from "@tanstack/react-query";
import { getLocalImageTools } from "@/services/api/local-creation";

export function useLocalImageTools(enabled = true) {
    return useQuery({
        queryKey: ["local-image-tools"],
        queryFn: ({ signal }) => getLocalImageTools(signal),
        staleTime: 30_000,
        // Retry only inventory reads, never an edit or a provider submission.
        retry: 1,
        retryDelay: 600,
        enabled,
    });
}
