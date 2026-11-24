import { Journal, InMemoryReturnStore, SettlementLog } from "../src/index.js";
import { refundsSuite } from "../testing/suite.js";

refundsSuite("in-memory stores", () => ({ journal: new Journal(), settlements: new SettlementLog(), store: new InMemoryReturnStore() }));
