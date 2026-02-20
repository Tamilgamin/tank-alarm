import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  StyleSheet,
  Text,
  View,
  Pressable,
  Alert,
  Platform,
  Switch,
  ActivityIndicator,
  Dimensions,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons, MaterialCommunityIcons, Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withSpring,
  withRepeat,
  withSequence,
  Easing,
  interpolateColor,
} from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";
import AsyncStorage from "@react-native-async-storage/async-storage";

const DEFAULT_IP = "192.168.4.8";
const REFRESH_INTERVAL = 10000;

interface TankData {
  distance: number;
  percent: number;
}

type TankStatus = "LOW" | "OK" | "FULL";

function getStatus(percent: number): TankStatus {
  if (percent > 80) return "FULL";
  if (percent >= 30) return "OK";
  return "LOW";
}

function getStatusColor(status: TankStatus): string {
  switch (status) {
    case "LOW":
      return "#FF453A";
    case "OK":
      return "#30D158";
    case "FULL":
      return "#0A84FF";
  }
}

function getStatusIcon(status: TankStatus): string {
  switch (status) {
    case "LOW":
      return "alert-circle";
    case "OK":
      return "checkmark-circle";
    case "FULL":
      return "water";
  }
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

function CircularProgress({
  percent,
  status,
  size = 220,
  strokeWidth = 14,
}: {
  percent: number;
  status: TankStatus;
  size?: number;
  strokeWidth?: number;
}) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const animatedProgress = useSharedValue(0);

  useEffect(() => {
    animatedProgress.value = withTiming(percent / 100, {
      duration: 1200,
      easing: Easing.bezierFn(0.25, 0.1, 0.25, 1),
    });
  }, [percent]);

  const strokeDashoffset = circumference * (1 - percent / 100);
  const color = getStatusColor(status);

  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <Svg width={size} height={size} style={{ transform: [{ rotate: "-90deg" }] }}>
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke="rgba(255,255,255,0.06)"
          strokeWidth={strokeWidth}
          fill="none"
        />
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={color}
          strokeWidth={strokeWidth}
          fill="none"
          strokeDasharray={circumference}
          strokeDashoffset={strokeDashoffset}
          strokeLinecap="round"
        />
      </Svg>
      <View style={styles.circleCenter}>
        <Text style={[styles.percentText, { color }]}>{percent}%</Text>
        <Text style={styles.percentLabel}>Tank Level</Text>
      </View>
    </View>
  );
}

export default function TankMonitorScreen() {
  const insets = useSafeAreaInsets();
  const [tankData, setTankData] = useState<TankData | null>(null);
  const [isOffline, setIsOffline] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [alarmEnabled, setAlarmEnabled] = useState(true);
  const [deviceIp, setDeviceIp] = useState(DEFAULT_IP);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const lastAlertedFull = useRef(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const alarmEnabledRef = useRef(alarmEnabled);
  const deviceIpRef = useRef(deviceIp);
  const isFetchingRef = useRef(false);

  useEffect(() => {
    alarmEnabledRef.current = alarmEnabled;
  }, [alarmEnabled]);

  useEffect(() => {
    deviceIpRef.current = deviceIp;
  }, [deviceIp]);

  const pulseAnim = useSharedValue(1);
  const fadeAnim = useSharedValue(0);
  const refreshSpin = useSharedValue(0);

  useEffect(() => {
    fadeAnim.value = withTiming(1, { duration: 600 });
    loadSettings();
  }, []);

  const loadSettings = async () => {
    try {
      const savedAlarm = await AsyncStorage.getItem("@alarm_enabled");
      const savedIp = await AsyncStorage.getItem("@device_ip");
      if (savedAlarm !== null) setAlarmEnabled(savedAlarm === "true");
      if (savedIp !== null) setDeviceIp(savedIp);
    } catch {}
  };

  const saveAlarmSetting = async (value: boolean) => {
    try {
      await AsyncStorage.setItem("@alarm_enabled", value.toString());
    } catch {}
  };

  const fetchTankData = useCallback(async (showRefreshing = false) => {
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;

    if (showRefreshing) {
      setIsRefreshing(true);
      refreshSpin.value = withTiming(refreshSpin.value + 360, { duration: 800 });
    }

    const ip = deviceIpRef.current;

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);

      const response = await fetch(`http://${ip}/level`, {
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!response.ok) throw new Error("Bad response");

      const data: TankData = await response.json();
      setTankData(data);
      setIsOffline(false);
      setLastUpdated(new Date());

      if (data.percent > 80 && alarmEnabledRef.current && !lastAlertedFull.current) {
        lastAlertedFull.current = true;
        if (Platform.OS !== "web") {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        }
        Alert.alert(
          "Tank FULL",
          `Water tank is at ${data.percent}%. Consider turning off the pump.`,
          [{ text: "OK" }]
        );
        pulseAnim.value = withRepeat(
          withSequence(
            withTiming(1.08, { duration: 300 }),
            withTiming(1, { duration: 300 })
          ),
          3,
          true
        );
      } else if (data.percent <= 80) {
        lastAlertedFull.current = false;
      }
    } catch {
      setIsOffline(true);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
      isFetchingRef.current = false;
    }
  }, []);

  useEffect(() => {
    fetchTankData();
    intervalRef.current = setInterval(() => fetchTankData(), REFRESH_INTERVAL);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, []);

  const handleRefresh = () => {
    if (Platform.OS !== "web") {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    }
    fetchTankData(true);
  };

  const toggleAlarm = (value: boolean) => {
    setAlarmEnabled(value);
    saveAlarmSetting(value);
    if (Platform.OS !== "web") {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
  };

  const containerStyle = useAnimatedStyle(() => ({
    opacity: fadeAnim.value,
  }));

  const pulseStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pulseAnim.value }],
  }));

  const refreshStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${refreshSpin.value}deg` }],
  }));

  const status = tankData ? getStatus(tankData.percent) : null;
  const statusColor = status ? getStatusColor(status) : "#5A7A9A";

  const webTopInset = Platform.OS === "web" ? 67 : 0;
  const webBottomInset = Platform.OS === "web" ? 34 : 0;

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <Animated.View
        style={[
          styles.content,
          containerStyle,
          {
            paddingTop: insets.top + webTopInset + 16,
            paddingBottom: insets.bottom + webBottomInset + 16,
          },
        ]}
      >
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <MaterialCommunityIcons name="water-pump" size={26} color="#0A84FF" />
            <Text style={styles.headerTitle}>Tank Monitor</Text>
          </View>
          <Animated.View style={refreshStyle}>
            <Pressable onPress={handleRefresh} hitSlop={12}>
              <Feather
                name="refresh-cw"
                size={22}
                color={isRefreshing ? "#0A84FF" : "#8EA8C3"}
              />
            </Pressable>
          </Animated.View>
        </View>

        {isLoading ? (
          <View style={styles.centerContent}>
            <ActivityIndicator size="large" color="#0A84FF" />
            <Text style={styles.loadingText}>Connecting to device...</Text>
          </View>
        ) : isOffline ? (
          <View style={styles.centerContent}>
            <View style={styles.offlineIconWrap}>
              <Ionicons name="cloud-offline" size={56} color="#FF6B6B" />
            </View>
            <Text style={styles.offlineTitle}>Device Offline</Text>
            <Text style={styles.offlineSubtitle}>
              Cannot reach ESP8266 at {deviceIp}
            </Text>
            <Text style={styles.offlineHint}>
              Make sure you're connected to the same WiFi network as the device
            </Text>
            <Pressable
              onPress={handleRefresh}
              style={({ pressed }) => [
                styles.retryButton,
                pressed && { opacity: 0.8, transform: [{ scale: 0.97 }] },
              ]}
            >
              <Feather name="refresh-cw" size={18} color="#FFF" />
              <Text style={styles.retryButtonText}>Retry Connection</Text>
            </Pressable>
          </View>
        ) : tankData ? (
          <View style={styles.dataContent}>
            <Animated.View style={[styles.progressWrap, pulseStyle]}>
              <CircularProgress
                percent={tankData.percent}
                status={getStatus(tankData.percent)}
              />
            </Animated.View>

            <View style={styles.statusBadge}>
              <View
                style={[
                  styles.statusDot,
                  { backgroundColor: statusColor },
                ]}
              />
              <Ionicons
                name={getStatusIcon(status!) as any}
                size={18}
                color={statusColor}
              />
              <Text style={[styles.statusText, { color: statusColor }]}>
                {status}
              </Text>
            </View>

            <View style={styles.cardsRow}>
              <View style={styles.card}>
                <View style={styles.cardIconWrap}>
                  <MaterialCommunityIcons
                    name="ruler"
                    size={22}
                    color="#64D2FF"
                  />
                </View>
                <Text style={styles.cardValue}>{tankData.distance} cm</Text>
                <Text style={styles.cardLabel}>Distance</Text>
              </View>

              <View style={styles.card}>
                <View style={styles.cardIconWrap}>
                  <Ionicons name="timer-outline" size={22} color="#FFD60A" />
                </View>
                <Text style={styles.cardValue}>10s</Text>
                <Text style={styles.cardLabel}>Auto Refresh</Text>
              </View>
            </View>

            <View style={styles.alarmCard}>
              <View style={styles.alarmLeft}>
                <View style={styles.alarmIconWrap}>
                  <Ionicons
                    name={alarmEnabled ? "notifications" : "notifications-off"}
                    size={22}
                    color={alarmEnabled ? "#FFD60A" : "#5A7A9A"}
                  />
                </View>
                <View>
                  <Text style={styles.alarmTitle}>Full Tank Alert</Text>
                  <Text style={styles.alarmSubtitle}>
                    {alarmEnabled ? "Vibrate when tank is full" : "Alerts disabled"}
                  </Text>
                </View>
              </View>
              <Switch
                value={alarmEnabled}
                onValueChange={toggleAlarm}
                trackColor={{ false: "#1E3A54", true: "rgba(10,132,255,0.4)" }}
                thumbColor={alarmEnabled ? "#0A84FF" : "#5A7A9A"}
              />
            </View>

            {lastUpdated && (
              <Text style={styles.lastUpdated}>
                Last updated: {lastUpdated.toLocaleTimeString()}
              </Text>
            )}
          </View>
        ) : null}
      </Animated.View>
    </View>
  );
}

const { width } = Dimensions.get("window");

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#0C1B2A",
  },
  content: {
    flex: 1,
    paddingHorizontal: 20,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 24,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  headerTitle: {
    fontSize: 24,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
  centerContent: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: 12,
  },
  loadingText: {
    fontSize: 16,
    fontFamily: "Inter_500Medium",
    color: "#8EA8C3",
    marginTop: 8,
  },
  offlineIconWrap: {
    width: 100,
    height: 100,
    borderRadius: 50,
    backgroundColor: "rgba(255,107,107,0.1)",
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 8,
  },
  offlineTitle: {
    fontSize: 22,
    fontFamily: "Inter_700Bold",
    color: "#FF6B6B",
  },
  offlineSubtitle: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    color: "#8EA8C3",
    textAlign: "center",
  },
  offlineHint: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "#5A7A9A",
    textAlign: "center",
    paddingHorizontal: 32,
    lineHeight: 20,
  },
  retryButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#0A84FF",
    paddingVertical: 14,
    paddingHorizontal: 28,
    borderRadius: 14,
    marginTop: 12,
  },
  retryButtonText: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
    color: "#FFFFFF",
  },
  dataContent: {
    flex: 1,
    alignItems: "center",
    gap: 20,
  },
  progressWrap: {
    marginTop: 8,
    marginBottom: 4,
  },
  circleCenter: {
    position: "absolute",
    justifyContent: "center",
    alignItems: "center",
  },
  percentText: {
    fontSize: 44,
    fontFamily: "Inter_700Bold",
  },
  percentLabel: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: "#8EA8C3",
    marginTop: 2,
  },
  statusBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "rgba(255,255,255,0.05)",
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 24,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  statusText: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1,
  },
  cardsRow: {
    flexDirection: "row",
    gap: 12,
    width: "100%",
  },
  card: {
    flex: 1,
    backgroundColor: "#142638",
    borderRadius: 18,
    padding: 18,
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.04)",
  },
  cardIconWrap: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.05)",
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 4,
  },
  cardValue: {
    fontSize: 20,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
  cardLabel: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#5A7A9A",
  },
  alarmCard: {
    width: "100%",
    backgroundColor: "#142638",
    borderRadius: 18,
    padding: 18,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.04)",
  },
  alarmLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  alarmIconWrap: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.05)",
    justifyContent: "center",
    alignItems: "center",
  },
  alarmTitle: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
    color: "#FFFFFF",
  },
  alarmSubtitle: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#5A7A9A",
    marginTop: 2,
  },
  lastUpdated: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#5A7A9A",
    marginTop: 4,
  },
});
