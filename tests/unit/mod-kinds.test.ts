import { describe, expect, it } from "vitest";
import { kindOf } from "@/components/gta/modKinds";

const mod = (name: string, summary: string, category = "fun") => ({ name, summary, category });

describe("mod kinds", () => {
  it("puts mods about cars, bikes and driving in Vehicles", () => {
    expect(kindOf(mod("FlyingCarsGTAVI", "The San Andreas flying cars cheat for GTA VI."))).toBe("vehicles");
    expect(kindOf(mod("Wheel Bridge", "Play GTA VI with a real racing wheel: force feedback."))).toBe("vehicles");
    expect(kindOf(mod("Evail Speedometer", "A speedometer for every kind of vehicle.", "other"))).toBe("vehicles");
    expect(kindOf(mod("Rocket Powered Motorcycle Glider", "Glide wings for any motorcycle."))).toBe("vehicles");
  });

  it("leaves radios, phone apps and save editors where they are", () => {
    expect(kindOf(mod("Radio Volume Control", "Turn the car radio up and down.", "other"))).toBe("other");
    expect(kindOf(mod("Vice Living", "Buy homes, furniture, businesses, cars and clothes from GTA VI's own phone."))).toBe("fun");
    expect(kindOf(mod("After Hours Save Lab", "Edit money, stats and cars in your saves.", "other"))).toBe("other");
  });

  it("keeps menus, multiplayer and hooks in their own kind even when they spawn cars", () => {
    expect(kindOf(mod("VI Trainer", "A trainer with a vehicle spawner.", "menus"))).toBe("menus");
    expect(kindOf(mod("XEL Framework", "Roleplay with owned vehicles.", "multiplayer"))).toBe("multiplayer");
  });

  it("only looks at the first sentence of the summary", () => {
    expect(kindOf(mod("GPS Heads-Up Display", "Draws your route right onto the road. Works in cars, boats and planes.", "other"))).toBe("other");
  });

  it("files an unknown kind under Other", () => {
    expect(kindOf(mod("Thing", "Something new.", "weather"))).toBe("other");
  });
});
