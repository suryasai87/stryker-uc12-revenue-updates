import { lazy } from "react";
import { RouteObject } from "react-router-dom";
import { Layout } from "./shell/Layout";

// Every page is a lazy chunk; Layout wraps each in an ErrorBoundary (reset on navigation) + Suspense.
const HowItWorks = lazy(() => import("./pages/how-it-works/HowItWorks"));
const WeeklyUpdate = lazy(() => import("./pages/weekly/WeeklyUpdate"));
const History = lazy(() => import("./pages/history/History"));
const Chat = lazy(() => import("./pages/chat/Chat"));
const Mapping = lazy(() => import("./pages/mapping/Mapping"));
const Pipelines = lazy(() => import("./pages/pipelines/Pipelines"));
const Alerting = lazy(() => import("./pages/alerting/Alerting"));
const DataModel = lazy(() => import("./pages/data-model/DataModel"));
const Admin = lazy(() => import("./pages/admin/Admin"));
const NotFound = lazy(() => import("./pages/NotFound"));

export const PAGE_ROUTES: RouteObject[] = [
  { index: true, element: <HowItWorks /> },
  { path: "weekly", element: <WeeklyUpdate /> },
  { path: "history", element: <History /> },
  { path: "history/:digestId", element: <History /> },
  { path: "chat", element: <Chat /> },
  { path: "mapping", element: <Mapping /> },
  { path: "pipelines", element: <Pipelines /> },
  { path: "alerting", element: <Alerting /> },
  { path: "data-model", element: <DataModel /> },
  { path: "admin", element: <Admin /> },
  { path: "*", element: <NotFound /> },
];

export const ROUTES: RouteObject[] = [{ path: "/", element: <Layout />, children: PAGE_ROUTES }];
