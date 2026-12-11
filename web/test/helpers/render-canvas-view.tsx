import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";

export function renderCanvasView(element: ReactNode, client = new QueryClient()) {
    return renderToStaticMarkup(
        <QueryClientProvider client={client}>
            <MemoryRouter>{element}</MemoryRouter>
        </QueryClientProvider>,
    );
}
