import { createContext } from "react";
import type { NativeTurnDrafts } from "../chat/chat-native-drafts";
import type { CrewSnapshot } from "./canvas-crew-state";
import type { OrderCard } from "./canvas-crew-media";

export const CanvasCrewContext = createContext<{
    state?: CrewSnapshot;
    drafts: ReadonlyMap<string, NativeTurnDrafts>;
    cards: readonly OrderCard[];
} | null>(null);
