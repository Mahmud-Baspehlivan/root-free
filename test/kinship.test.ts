import { test } from "node:test";
import assert from "node:assert/strict";
import { findKinship, stepWord } from "../web/src/kinship-calc.ts";
import type { Gender, Person, Relationship, Tree } from "../web/src/types.ts";

const person = (id: string, first: string, gender: Gender): Person => ({
  id,
  first,
  last: "",
  birth: "",
  death: "",
  gender,
  place: "",
  occupation: "",
  notes: "",
  photo: null,
  x: 0,
  y: 0,
});

const buildTree = (peopleList: Person[], relationships: Relationship[]): Tree => ({
  people: Object.fromEntries(peopleList.map((p) => [p.id, p])),
  relationships,
});

const family = buildTree(
  [
    person("dede_b", "Ali", "male"),
    person("babaanne", "Hatice", "female"),
    person("dede_a", "Hasan", "male"),
    person("anneanne", "Ayşe", "female"),
    person("baba", "Osman", "male"),
    person("anne", "Fatma", "female"),
    person("amca", "Yusuf", "male"),
    person("amca_esi", "Zeynep", "female"),
    person("hala", "Emine", "female"),
    person("hala_esi", "Mehmet", "male"),
    person("dayi", "Mustafa", "male"),
    person("teyze", "Elif", "female"),
    person("ben", "Mahmud", "male"),
    person("kardes", "Ahmet", "male"),
    person("kardes_esi", "Selin", "female"),
    person("es", "Merve", "female"),
    person("kayinpeder", "Kemal", "male"),
    person("kayinvalide", "Nalan", "female"),
    person("baldiz", "Buse", "female"),
    person("bacanak", "Can", "male"),
    person("kayinbirader", "Eren", "male"),
    person("kuzen", "Deniz", "male"),
    person("yegen", "Ada", "female"),
    person("cocuk", "Kerem", "male"),
    person("gelin", "Ece", "female"),
    person("dunur", "Hakan", "male"),
    person("yabanci", "Yabancı", "unknown"),
  ],
  [
    { a: "dede_b", b: "babaanne", type: "partner" },
    { a: "dede_b", b: "baba", type: "parent" },
    { a: "babaanne", b: "baba", type: "parent" },
    { a: "dede_b", b: "amca", type: "parent" },
    { a: "dede_b", b: "hala", type: "parent" },
    { a: "amca", b: "amca_esi", type: "partner" },
    { a: "hala", b: "hala_esi", type: "partner" },
    { a: "amca", b: "kuzen", type: "parent" },
    { a: "dede_a", b: "anneanne", type: "partner" },
    { a: "dede_a", b: "anne", type: "parent" },
    { a: "anneanne", b: "anne", type: "parent" },
    { a: "dede_a", b: "dayi", type: "parent" },
    { a: "dede_a", b: "teyze", type: "parent" },
    { a: "baba", b: "anne", type: "partner" },
    { a: "baba", b: "ben", type: "parent" },
    { a: "anne", b: "ben", type: "parent" },
    { a: "baba", b: "kardes", type: "parent" },
    { a: "anne", b: "kardes", type: "parent" },
    { a: "kardes", b: "kardes_esi", type: "partner" },
    { a: "kardes", b: "yegen", type: "parent" },
    { a: "ben", b: "es", type: "partner" },
    { a: "kayinpeder", b: "kayinvalide", type: "partner" },
    { a: "kayinpeder", b: "es", type: "parent" },
    { a: "kayinvalide", b: "es", type: "parent" },
    { a: "kayinpeder", b: "baldiz", type: "parent" },
    { a: "kayinpeder", b: "kayinbirader", type: "parent" },
    { a: "baldiz", b: "bacanak", type: "partner" },
    { a: "ben", b: "cocuk", type: "parent" },
    { a: "es", b: "cocuk", type: "parent" },
    { a: "cocuk", b: "gelin", type: "partner" },
    { a: "dunur", b: "gelin", type: "parent" },
  ],
);

test("identifies Turkish blood relations including maternal and paternal sides", () => {
  assert.equal(findKinship(family, "ben", "ben", "tr")?.label, "Kendisi");
  assert.equal(findKinship(family, "ben", "baba", "tr")?.label, "Baba");
  assert.equal(findKinship(family, "ben", "anne", "tr")?.label, "Anne");
  assert.equal(findKinship(family, "ben", "dede_b", "tr")?.label, "Dede");
  assert.equal(findKinship(family, "ben", "babaanne", "tr")?.label, "Babaanne");
  assert.equal(findKinship(family, "ben", "anneanne", "tr")?.label, "Anneanne");
  assert.equal(findKinship(family, "ben", "amca", "tr")?.label, "Amca");
  assert.equal(findKinship(family, "ben", "hala", "tr")?.label, "Hala");
  assert.equal(findKinship(family, "ben", "dayi", "tr")?.label, "Dayı");
  assert.equal(findKinship(family, "ben", "teyze", "tr")?.label, "Teyze");
  assert.equal(findKinship(family, "ben", "kardes", "tr")?.label, "Erkek kardeş");
  assert.equal(findKinship(family, "ben", "kuzen", "tr")?.label, "Kuzen");
  assert.equal(findKinship(family, "ben", "yegen", "tr")?.label, "Yeğen");
  assert.equal(findKinship(family, "ben", "cocuk", "tr")?.label, "Oğul");
});

test("identifies Turkish in-law relations accurately", () => {
  assert.equal(findKinship(family, "ben", "es", "tr")?.label, "Eş");
  assert.equal(findKinship(family, "ben", "kayinpeder", "tr")?.label, "Kayınpeder");
  assert.equal(findKinship(family, "ben", "kayinvalide", "tr")?.label, "Kayınvalide");
  assert.equal(findKinship(family, "ben", "baldiz", "tr")?.label, "Baldız");
  assert.equal(findKinship(family, "ben", "kayinbirader", "tr")?.label, "Kayınbirader");
  assert.equal(findKinship(family, "ben", "bacanak", "tr")?.label, "Bacanak");
  assert.equal(findKinship(family, "es", "kardes_esi", "tr")?.label, "Elti");
  assert.equal(findKinship(family, "ben", "kardes_esi", "tr")?.label, "Yenge");
  assert.equal(findKinship(family, "ben", "amca_esi", "tr")?.label, "Yenge");
  assert.equal(findKinship(family, "ben", "hala_esi", "tr")?.label, "Enişte");
  assert.equal(findKinship(family, "ben", "gelin", "tr")?.label, "Gelin");
  assert.equal(findKinship(family, "ben", "dunur", "tr")?.label, "Dünür");
});

test("supports English labels, explicit sibling links, and disconnected people", () => {
  assert.equal(findKinship(family, "ben", "babaanne", "en")?.label, "Grandmother");
  assert.equal(findKinship(family, "ben", "dayi", "en")?.label, "Uncle");
  assert.equal(findKinship(family, "ben", "gelin", "en")?.label, "Daughter-in-law");
  assert.equal(findKinship(family, "ben", "dunur", "en")?.label, "Co-parent-in-law");
  assert.equal(findKinship(family, "ben", "yabanci", "tr"), null);

  const sibOnly = buildTree(
    [person("p1", "A", "male"), person("p2", "B", "female"), person("p3", "C", "male")],
    [
      { a: "p1", b: "p2", type: "sibling" },
      { a: "p2", b: "p3", type: "partner" },
    ],
  );
  assert.equal(findKinship(sibOnly, "p1", "p2", "tr")?.label, "Kız kardeş");
  assert.equal(findKinship(sibOnly, "p1", "p3", "tr")?.label, "Enişte");
  assert.equal(stepWord("up", "male", "tr"), "babası");
  assert.equal(stepWord("down", "female", "en"), "daughter");
});
