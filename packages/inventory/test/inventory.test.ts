import { InMemoryInventoryStore } from "../src/index.js";
import { inventorySuite } from "../testing/suite.js";

inventorySuite("in-memory store", () => new InMemoryInventoryStore());
