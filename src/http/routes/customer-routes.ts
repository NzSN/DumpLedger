import type { FastifyInstance } from "fastify";

import {
  decodeCreateCaseRequest,
  decodeCreateCustomerRequest,
  encodeCaseSummary,
  encodeCreateCustomerResponse,
  encodeCustomerDetailResponse,
  encodeCustomerListResponse,
  encodeDashboardResponse,
} from "@dump-ledger/http-contracts";
import {
  authorizeSessionOrAnalyzer,
  contractErrorFor,
  decodeJsonRequest,
  jsonRequireMutation,
  jsonRequireSession,
  sendError,
} from "../contracts/json.js";
import { userActor } from "../../auth/sessions.js";
import type { RouteContext } from "./common.js";

/**
 * Customer, dashboard, and create-case routes (design section 7.3).
 *
 * The JSON dashboard and create mutations use the bounded application-port
 * query methods; no /api route reads the whole engine projection. The legacy
 * HTML dashboard/customer pages were deleted in the Phase-5 cutover; `/` and
 * `/customers` now serve the React shell from static-web.
 */
export function registerCustomerRoutes(server: FastifyInstance, ctx: RouteContext): void {
  const { options } = ctx;

  server.get("/api/v1/dashboard", async (request, reply) => {
    if (jsonRequireSession(request, reply, options.sessions, { permission: "case.read" }) === undefined) return reply;
    const dashboard = options.application.dashboard();
    return reply.type("application/json; charset=utf-8").send(encodeDashboardResponse(dashboard));
  });

  // The analyzer token may list customers (id + display name) so analyzers
  // can resolve a customer's display name to its id for scoped work.
  server.get("/api/v1/customers", async (request, reply) => {
    if (authorizeSessionOrAnalyzer(request, reply, options) === undefined) return reply;
    const response = options.application.listCustomers();
    return reply.type("application/json; charset=utf-8").send(encodeCustomerListResponse(response));
  });

  server.get<{ Params: { customerId: string } }>("/api/v1/customers/:customerId", async (request, reply) => {
    if (jsonRequireSession(request, reply, options.sessions, { permission: "case.read" }) === undefined) return reply;
    const detail = options.application.customerDetail(request.params.customerId);
    if (detail === undefined) return sendError(reply, "not_found");
    return reply.type("application/json; charset=utf-8").send(encodeCustomerDetailResponse(detail));
  });

  server.post("/api/v1/customers", async (request, reply) => {
    const session = jsonRequireMutation(request, reply, options.sessions, options.allowedOrigins, { permission: "case.mutate" });
    if (session === undefined) return reply;
    const decoded = decodeJsonRequest(request, decodeCreateCustomerRequest);
    if (!decoded.ok) return sendError(reply, "invalid_request");
    const result = options.application.usingActor(userActor(session), () => options.application.createCustomer(decoded.value.displayName));
    if (!result.ok || result.id === undefined || result.customerNo === undefined) {
      return sendError(reply, result.ok ? "internal_error" : contractErrorFor(result.code));
    }
    return reply
      .code(201)
      .type("application/json; charset=utf-8")
      .send(
        encodeCreateCustomerResponse({
          customer: { customerId: result.id, displayName: decoded.value.displayName, customerNo: result.customerNo },
        }),
      );
  });

  server.post<{ Params: { customerId: string } }>("/api/v1/customers/:customerId/cases", async (request, reply) => {
    const session = jsonRequireMutation(request, reply, options.sessions, options.allowedOrigins, { permission: "case.mutate" });
    if (session === undefined) return reply;
    const decoded = decodeJsonRequest(request, decodeCreateCaseRequest);
    if (!decoded.ok) return sendError(reply, "invalid_request");
    const result = options.application.usingActor(userActor(session), () => options.application.createCase(request.params.customerId, decoded.value.title));
    if (!result.ok || result.id === undefined) {
      return sendError(reply, result.ok ? "internal_error" : contractErrorFor(result.code));
    }
    const summary = options.application.caseSummary(result.id);
    if (summary === undefined) return sendError(reply, "internal_error");
    return reply.code(201).type("application/json; charset=utf-8").send(encodeCaseSummary(summary));
  });
}
