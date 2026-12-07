import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./app.js";
import { prisma } from "./prisma.js";

async function serve(t: test.TestContext) {
  const server = createApp({ auth: false }).listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}
function stub(t: test.TestContext, target: any, key: string, handler: any) {
  const old = target[key]; target[key] = handler; t.after(() => { target[key] = old; });
}

test("the public /fleet/api exposes employee routes only, never HR administration", async t => {
  const root = await serve(t);
  for (const [method, path] of [["GET", "/vehicle-board"], ["GET", "/vehicle-bookings"], ["POST", "/vehicle-bookings"], ["DELETE", "/vehicle-trips/t1"], ["GET", "/vehicles/c1/maintenance"], ["GET", "/vehicle-trips"], ["PUT", "/vehicle-trips/t1/complete"], ["GET", "/employees"], ["GET", "/vehicle-drivers"]] as const) {
    const response = await fetch(`${root}/fleet/api${path}`, { method, headers: { "Content-Type": "application/json" }, body: method === "GET" ? undefined : "{}" });
    assert.equal(response.status, 404, `${method} ${path}`);
  }
});

test("the public car list shows only what the page needs, and the old car stickers and trip links are gone", async t => {
  stub(t, prisma.vehicle, "findMany", async ({ select }: any) => {
    assert.equal(select.assigned, undefined, "no internal assignment field");
    return [{ id: "c1", plate: "ABC 1", model: "Myvi", category: "Pool", photo: null, mileage: 10, serviceAt: 1000, serviceDueDate: null, status: "AVAILABLE" }];
  });
  const root = await serve(t);
  assert.equal((await (await fetch(`${root}/fleet/api/vehicles`)).json())[0].plate, "ABC 1");
  for (const [method, path] of [["GET", "/cars/c1"], ["GET", `/vehicle-trips/resume/${"x".repeat(32)}`], ["POST", "/vehicle-trips/t1/arrive"], ["POST", "/vehicle-trips/t1/check-in"]] as const) {
    const response = await fetch(`${root}/fleet/api${path}`, { method, headers: { "Content-Type": "application/json" }, body: method === "GET" ? undefined : "{}" });
    assert.equal(response.status, 404, `${method} ${path}`);
  }
});

test("Start trip on a booking made ahead claims the car in the same step, and needs an odometer photo", async t => {
  stub(t, prisma.employee, "findFirst", async () => ({ id: "e", employeeId: "EMP1", name: "Ali", status: "ACTIVE" }));
  const startsAt = new Date(Date.now() + 10 * 60000);
  const car: any = { id: "c1", status: "AVAILABLE", mileage: 500, serviceAt: 10000, serviceDueDate: null, archivedAt: null };
  const trip: any = { id: "t1", vehicleId: "c1", driverEmployeeId: "EMP1", status: "BOOKED", archivedAt: null, bookedFrom: startsAt, startedAt: startsAt, odometerStart: 400 };
  const withCar = () => ({ ...trip, vehicle: { ...car } });
  const tx: any = {
    $queryRaw: async () => [],
    vehicleTrip: {
      findUnique: async () => withCar(), findUniqueOrThrow: async () => withCar(), findFirst: async () => null,
      update: async ({ data }: any) => { Object.assign(trip, data); return withCar(); },
      updateMany: async ({ where, data }: any) => { if (where.status && where.status !== trip.status) return { count: 0 }; Object.assign(trip, data); return { count: 1 }; }
    },
    vehicle: { update: async ({ data }: any) => Object.assign(car, data) }
  };
  stub(t, prisma, "$transaction", async (run: any) => run(tx));
  const root = await serve(t);
  const body = { driverEmployeeId: "EMP1", driverName: "Ali", odometerStart: 520, fuelBefore: 70, conditionBefore: "GOOD", checksBefore: { exterior: true, tyres: true, lights: true, documents: true } };
  const start = (extra: object) => fetch(`${root}/fleet/api/vehicle-trips/t1/depart`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, ...extra }) });
  const noPhoto = await start({});
  assert.equal(noPhoto.status, 400);
  assert.match((await noPhoto.json()).message, /photo of the odometer/);
  assert.equal(trip.status, "BOOKED", "nothing changes without the photo");
  assert.equal((await start({ odometerPhotoBefore: "data:image/jpeg;base64,eA==" })).status, 200);
  assert.equal(trip.status, "IN_PROGRESS", "booked straight to on the road, no separate check-in");
  assert.equal(car.status, "IN_USE");
  assert.equal(car.mileage, 520);
});

test("only the trip's driver can end the trip on the public page, with an odometer photo", async t => {
  stub(t, prisma.employee, "findFirst", async ({ where }: any) => ({ id: "e", employeeId: where.employeeId.equals, name: where.employeeId.equals === "EMP1" ? "Ali" : "Siti", status: "ACTIVE" }));
  const trip: any = { id: "t1", vehicleId: "c1", driverEmployeeId: "EMP1", status: "IN_PROGRESS", archivedAt: null, odometerStart: 100, locationConsent: false, vehicle: { serviceAt: 10000, serviceDueDate: null } };
  const tx: any = {
    $queryRaw: async () => [],
    vehicleTrip: { findUniqueOrThrow: async () => trip, update: async ({ data }: any) => Object.assign(trip, data) },
    vehicle: { update: async () => ({}) }
  };
  stub(t, prisma, "$transaction", async (run: any) => run(tx));
  const root = await serve(t);
  const body = { odometerEnd: 150, odometerPhotoAfter: "data:image/jpeg;base64,eA==", fuelAfter: 50, conditionAfter: "GOOD", checksAfter: { interiorClean: true, fuelCardReturned: true, belongingsRemoved: true, damageReported: false } };
  const send = (who: object) => fetch(`${root}/fleet/api/vehicle-trips/t1/return`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, ...who }) });
  const noPhoto = await send({ driverEmployeeId: "EMP1", driverName: "Ali", odometerPhotoAfter: null });
  assert.equal(noPhoto.status, 400, "ending a trip needs an odometer photo");
  assert.match((await noPhoto.json()).message, /photo of the odometer/);
  assert.equal((await send({ driverEmployeeId: "EMP2", driverName: "Siti" })).status, 403);
  assert.equal(trip.status, "IN_PROGRESS");
  assert.equal((await send({ driverEmployeeId: "EMP1", driverName: "Ali" })).status, 200);
  assert.equal(trip.status, "COMPLETED");
});
