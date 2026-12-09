import { type ClientSchema, a, defineData } from '@aws-amplify/backend';
import { transitGateway } from '../functions/transit-gateway/resource';
import { retentionCleanup } from '../functions/retention-cleanup/resource';

const schema = a
  .schema({
    // Server-only signing key storage; SYSTEM_ONLY group is never assigned to users,
    // so only transitGateway Lambda (via schema-level IAM) can read/create it.
    SystemSecret: a
      .model({
        keyId: a.id().required(),
        secretValue: a.string().required(),
      })
      .identifier(['keyId'])
      .authorization((allow) => [allow.group('SYSTEM_ONLY')]),

    // Bus fleet registry; qrSecret is protected from public API callers
    Bus: a
      .model({
        busId: a.id().required(),
        routeName: a.string().required(),
        destination: a.string(),
        stopsJson: a.string(),
        routePolylineJson: a.string(),
        allowUnpaidUntil: a.datetime(),
        capacity: a.integer().default(45),
        qrSecret: a.string().required(),
        isActive: a.boolean().default(true),
      })
      .identifier(['busId'])
      .authorization((allow) => [allow.group('ADMINS')]),

    // User registry; stores salted SHA-256 pinHash and lockout counters, never cleartext PINs
    UserProfile: a
      .model({
        userId: a.id().required(),
        loginId: a.string().required(),
        pinHash: a.string().required(),
        fullName: a.string().required(),
        role: a.string().required(),
        phone: a.string(),
        assignedBusId: a.string(),
        parentOfStudentId: a.string(),
        // JSON {name, lat, lng} copied from the bus route when assigned
        pickupStopJson: a.string(),
        dropStopJson: a.string(),
        feePaid: a.boolean().default(true),
        feeReceiptId: a.string(),
        feeValidUntil: a.datetime(),
        failedAttempts: a.integer().default(0),
        lockedUntil: a.datetime(),
        // When the user acknowledged the in-app privacy notice
        privacyNoticeAt: a.datetime(),
      })
      .identifier(['userId'])
      .secondaryIndexes((index) => [index('loginId')])
      .authorization((allow) => [allow.group('ADMINS')]),

    Trip: a
      .model({
        busId: a.string().required(),
        driverId: a.string().required(),
        status: a.string().required(),
        destination: a.string(),
        tripDirection: a.string(),
        distanceKm: a.float().default(0),
        // JSON [[lat, lng], ...] of the path driven, appended by transitGateway
        pathJson: a.string(),
        sosCategory: a.string(),
        sosTriggerSource: a.string(),
        sosReporterIdsJson: a.string(),
        buzzerAlertId: a.string(),
        buzzerTriggeredAt: a.datetime(),
        startedAt: a.datetime(),
        endedAt: a.datetime(),
        // 'breakdown' when the driver ended the trip because the bus broke down
        endReason: a.string(),
      })
      .secondaryIndexes((index) => [index('busId')])
      .authorization((allow) => [
        allow.group('ADMINS'),
        allow.publicApiKey().to(['read']),
      ]),

    // Anonymous live bus coordinates/speed/occupancy; writes gated via transitGateway or ADMINS
    BusLocation: a
      .model({
        busId: a.id().required(),
        tripId: a.string().required(),
        lat: a.float().required(),
        lng: a.float().required(),
        speed: a.float().default(0),
        heading: a.float().default(0),
        boardedCount: a.integer().default(0),
        // Passengers currently on the bus; changed only by conditional updates in transitGateway
        onBoardCount: a.integer().default(0),
        destination: a.string(),
        tripDirection: a.string(),
        stopsJson: a.string(),
        routePolylineJson: a.string(),
        tripStatus: a.string(),
        sosCategory: a.string(),
        sosTriggerSource: a.string(),
        sosReporterCount: a.integer().default(0),
        buzzerAlertId: a.string(),
        buzzerTarget: a.string(),
        buzzerMessage: a.string(),
        buzzerTriggeredAt: a.datetime(),
      })
      .identifier(['busId'])
      .authorization((allow) => [
        allow.group('ADMINS'),
        allow.publicApiKey().to(['read']),
      ]),

    // Boarding ledger containing passenger PII & GPS; protected from unauthenticated reads/writes
    AttendanceLog: a
      .model({
        tripId: a.string().required(),
        busId: a.string().required(),
        studentId: a.string().required(),
        studentName: a.string().required(),
        scanLat: a.float(),
        scanLng: a.float(),
        scannedAt: a.datetime(),
        unpaidOverride: a.boolean().default(false),
        markedByAdmin: a.boolean().default(false),
        // One record per ride: boarding (scan*) and getting off (alight*)
        boardStopName: a.string(),
        // scan | driver | admin
        boardMethod: a.string(),
        alightedAt: a.datetime(),
        alightLat: a.float(),
        alightLng: a.float(),
        alightStopName: a.string(),
        // scan | trip_end | missed_scan | transfer | driver | admin | breakdown
        alightMethod: a.string(),
        // Rode a bus other than their assigned one
        isGuest: a.boolean().default(false),
        assignedBusId: a.string(),
      })
      // Only one new index per deploy: adding several at once made CloudFormation roll back
      .secondaryIndexes((index) => [index('studentId'), index('tripId')])
      .authorization((allow) => [allow.group('ADMINS')]),

    mobileLogin: a
      .mutation()
      .arguments({
        loginId: a.string().required(),
        pin: a.string().required(),
        role: a.string().required(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.publicApiKey()])
      .handler(a.handler.function(transitGateway)),

    driverTripAction: a
      .mutation()
      .arguments({
        sessionToken: a.string().required(),
        action: a.string().required(),
        tripId: a.string(),
        lat: a.float(),
        lng: a.float(),
        speed: a.float(),
        heading: a.float(),
        destination: a.string(),
        tripDirection: a.string(),
        sosCategory: a.string(),
        // Driver passenger list: mark_on / mark_off target, and end reason
        studentLoginId: a.string(),
        endReason: a.string(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.publicApiKey()])
      .handler(a.handler.function(transitGateway)),

    passengerSosAction: a
      .mutation()
      .arguments({
        sessionToken: a.string().required(),
        tripId: a.string(),
        category: a.string().required(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.publicApiKey()])
      .handler(a.handler.function(transitGateway)),

    changeMobilePin: a
      .mutation()
      .arguments({
        sessionToken: a.string().required(),
        currentPin: a.string().required(),
        newPin: a.string().required(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.publicApiKey()])
      .handler(a.handler.function(transitGateway)),

    verifyStudentBoarding: a
      .mutation()
      .arguments({
        sessionToken: a.string().required(),
        qrPayload: a.string().required(),
        scanLat: a.float(),
        scanLng: a.float(),
        // Deprecated and ignored; kept so already-installed apps still pass validation
        bypassGpsCheck: a.boolean(),
        // Second call after the passenger confirms "Get off here?"
        confirmAlight: a.boolean(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.publicApiKey()])
      .handler(a.handler.function(transitGateway)),

    acknowledgePrivacyNotice: a
      .mutation()
      .arguments({
        sessionToken: a.string().required(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.publicApiKey()])
      .handler(a.handler.function(transitGateway)),

    passengerRideStatus: a
      .query()
      .arguments({
        sessionToken: a.string().required(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.publicApiKey()])
      .handler(a.handler.function(transitGateway)),

    getParentWardStatus: a
      .query()
      .arguments({
        sessionToken: a.string().required(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.publicApiKey()])
      .handler(a.handler.function(transitGateway)),
  })
  .authorization((allow) => [allow.resource(transitGateway), allow.resource(retentionCleanup)]);

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: 'userPool',
    apiKeyAuthorizationMode: {
      expiresInDays: 365,
    },
  },
});
