import type { Express } from "express";
import { createServer, type Server } from "node:http";
import mqtt from "mqtt";
import { WebSocketServer, WebSocket } from "ws";

interface TankData {
  distance: number;
  percent: number;
  timestamp: number;
}

let latestTankData: TankData | null = null;
let mqttConnected = false;

export async function registerRoutes(app: Express): Promise<Server> {
  const httpServer = createServer(app);

  const brokerUrl = "wss://57f9938c484c4f0f9ad4b79b70ae3bf7.s1.eu.hivemq.cloud:8884/mqtt";
  const mqttUsername = process.env.MQTT_USERNAME;
  const mqttPassword = process.env.MQTT_PASSWORD;

  if (!mqttUsername || !mqttPassword) {
    console.error("MQTT_USERNAME or MQTT_PASSWORD not set");
  }

  const mqttClient = mqtt.connect(brokerUrl, {
    username: mqttUsername,
    password: mqttPassword,
    protocol: "wss",
    rejectUnauthorized: true,
    reconnectPeriod: 5000,
    connectTimeout: 10000,
  });

  mqttClient.on("connect", () => {
    console.log("MQTT connected to HiveMQ Cloud");
    mqttConnected = true;

    mqttClient.subscribe("tank/level", (err) => {
      if (err) console.error("Failed to subscribe to tank/level:", err);
      else console.log("Subscribed to tank/level");
    });

    mqttClient.subscribe("tank/status", (err) => {
      if (err) console.error("Failed to subscribe to tank/status:", err);
      else console.log("Subscribed to tank/status");
    });
  });

  mqttClient.on("error", (err) => {
    console.error("MQTT error:", err.message);
  });

  mqttClient.on("offline", () => {
    console.log("MQTT offline");
    mqttConnected = false;
  });

  mqttClient.on("reconnect", () => {
    console.log("MQTT reconnecting...");
  });

  mqttClient.on("close", () => {
    mqttConnected = false;
  });

  const wss = new WebSocketServer({ server: httpServer, path: "/ws/tank" });

  const broadcastToClients = (message: object) => {
    const payload = JSON.stringify(message);
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    });
  };

  mqttClient.on("message", (topic, message) => {
    const payload = message.toString();
    console.log(`MQTT [${topic}]: ${payload}`);

    if (topic === "tank/level") {
      try {
        const parsed = JSON.parse(payload);
        const percent = typeof parsed === "number" ? parsed : Number(parsed.percent ?? parsed);
        const distance = typeof parsed === "object" ? Number(parsed.distance ?? 0) : 0;

        latestTankData = {
          distance,
          percent: Math.max(0, Math.min(100, percent)),
          timestamp: Date.now(),
        };

        broadcastToClients({
          type: "tank_update",
          data: latestTankData,
        });
      } catch (e) {
        const percent = parseFloat(payload);
        if (!isNaN(percent)) {
          latestTankData = {
            distance: 0,
            percent: Math.max(0, Math.min(100, percent)),
            timestamp: Date.now(),
          };
          broadcastToClients({
            type: "tank_update",
            data: latestTankData,
          });
        }
      }
    }

    if (topic === "tank/status") {
      broadcastToClients({
        type: "tank_status",
        status: payload.trim().toUpperCase(),
        timestamp: Date.now(),
      });
    }
  });

  wss.on("connection", (ws) => {
    console.log("WebSocket client connected");

    ws.send(JSON.stringify({
      type: "connection",
      mqttConnected,
      data: latestTankData,
    }));

    ws.on("close", () => {
      console.log("WebSocket client disconnected");
    });
  });

  app.get("/api/tank/status", (_req, res) => {
    res.json({
      mqttConnected,
      data: latestTankData,
    });
  });

  return httpServer;
}
