import { syncActiveClientPlugins } from "../plugin-client-loader";

// The legacy editor registers its own slots only when opened.
syncActiveClientPlugins();
