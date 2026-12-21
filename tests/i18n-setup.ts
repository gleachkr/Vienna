// Unit tests run in English, from the source catalog: what `bun test`
// preloads (bunfig.toml).
import { i18n } from "../src/i18n";
import { messages } from "../src/locales/en/messages";

i18n.loadAndActivate({ locale: "en", messages });
