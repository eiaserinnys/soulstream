import { afterEach, expect, it } from "vitest";
import { shouldOpenMobileCardChat, useCardNavigation } from "./card-navigation";

afterEach(() => useCardNavigation.getState().close());

it("feed initial session is one-shot navigation state cleared by regular card open and close", () => {
  const navigation = useCardNavigation.getState();
  navigation.open("feed-card", "overlay", null, "feed-session");
  expect(useCardNavigation.getState()).toMatchObject({ cardId: "feed-card", initialSessionId: "feed-session" });

  useCardNavigation.getState().open("row-card", "overlay");
  expect(useCardNavigation.getState()).toMatchObject({ cardId: "row-card", initialSessionId: null });

  useCardNavigation.getState().open("feed-card", "overlay", null, "feed-session");
  useCardNavigation.getState().close();
  expect(useCardNavigation.getState()).toMatchObject({ cardId: null, initialSessionId: null });
});

it("marks only a preference-selected session for mobile chat",()=>{
  useCardNavigation.getState().open("card","overlay",null,"owner",true);
  expect(useCardNavigation.getState().openChat).toBe(true);
  useCardNavigation.getState().open("feed","overlay",null,"feed-session");
  expect(useCardNavigation.getState().openChat).toBe(false);
  useCardNavigation.getState().open("card","overlay",null,"owner",true);
  useCardNavigation.getState().close();
  expect(useCardNavigation.getState().openChat).toBe(false);
});
it("opens mobile chat for user selection or the matching preference selection",()=>{
  expect(shouldOpenMobileCardChat("automatic",false,"owner","owner")).toBe(false);
  expect(shouldOpenMobileCardChat("automatic",true,"owner","owner")).toBe(true);
  expect(shouldOpenMobileCardChat("automatic",true,"owner","other")).toBe(false);
  expect(shouldOpenMobileCardChat("user",false,null,"owner")).toBe(true);
});
