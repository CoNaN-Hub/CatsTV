import { createContext } from "react";

export const WorkspaceSearchContext = createContext<(() => void) | null>(null);
