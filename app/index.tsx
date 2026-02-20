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
  ScrollView,
  Modal,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons, MaterialCommunityIcons, Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { Audio } from "expo-av";
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withRepeat,
  withSequence,
  Easing,
} from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";
import AsyncStorage from "@react-native-async-storage/async-storage";

const DEFAULT_IP = "192.168.4.8";
const REFRESH_INTERVAL = 5000;

const ALARM_DURATIONS = [5, 10, 15, 20, 30];

let Notifications: any = null;
if (Platform.OS !== "web") {
  import("expo-notifications").then((mod) => {
    Notifications = mod;
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
  });
}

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

function CircularProgress({
  percent,
  status,
  size = 200,
  strokeWidth = 14,
}: {
  percent: number;
  status: TankStatus;
  size?: number;
  strokeWidth?: number;
}) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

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

async function generateAlarmTone(): Promise<Audio.Sound | null> {
  try {
    await Audio.setAudioModeAsync({
      allowsRecordingIOS: false,
      playsInSilentModeIOS: true,
      staysActiveInBackground: false,
      shouldDuckAndroid: false,
    });

    const { sound } = await Audio.Sound.createAsync(
      { uri: "https://actions.google.com/sounds/v1/alarms/alarm_clock.ogg" },
      { shouldPlay: false, isLooping: true, volume: 1.0 }
    );
    return sound;
  } catch {
    return null;
  }
}

export default function TankMonitorScreen() {
  const insets = useSafeAreaInsets();
  const [tankData, setTankData] = useState<TankData | null>(null);
  const [isOffline, setIsOffline] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [alarmEnabled, setAlarmEnabled] = useState(true);
  const [alarmDuration, setAlarmDuration] = useState(10);
  const [isAlarmPlaying, setIsAlarmPlaying] = useState(false);
  const [deviceIp, setDeviceIp] = useState(DEFAULT_IP);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const lastAlertedFull = useRef(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const alarmEnabledRef = useRef(alarmEnabled);
  const alarmDurationRef = useRef(alarmDuration);
  const deviceIpRef = useRef(deviceIp);
  const isFetchingRef = useRef(false);
  const soundRef = useRef<Audio.Sound | null>(null);
  const alarmTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    alarmEnabledRef.current = alarmEnabled;
  }, [alarmEnabled]);

  useEffect(() => {
    alarmDurationRef.current = alarmDuration;
  }, [alarmDuration]);

  useEffect(() => {
    deviceIpRef.current = deviceIp;
  }, [deviceIp]);

  const pulseAnim = useSharedValue(1);
  const fadeAnim = useSharedValue(0);
  const refreshSpin = useSharedValue(0);

  useEffect(() => {
    fadeAnim.value = withTiming(1, { duration: 600 });
    loadSettings();
    requestNotificationPermission();

    return () => {
      stopAlarm();
    };
  }, []);

  const requestNotificationPermission = async () => {
    if (Platform.OS === "web" || !Notifications) return;
    try {
      const { status } = await Notifications.requestPermissionsAsync();
      if (status !== "granted") {
        console.log("Notification permission not granted");
      }
    } catch {}
  };

  const loadSettings = async () => {
    try {
      const [savedAlarm, savedIp, savedDuration] = await Promise.all([
        AsyncStorage.getItem("@alarm_enabled"),
        AsyncStorage.getItem("@device_ip"),
        AsyncStorage.getItem("@alarm_duration"),
      ]);
      if (savedAlarm !== null) setAlarmEnabled(savedAlarm === "true");
      if (savedIp !== null) setDeviceIp(savedIp);
      if (savedDuration !== null) setAlarmDuration(parseInt(savedDuration, 10));
    } catch {}
  };

  const saveSetting = async (key: string, value: string) => {
    try {
      await AsyncStorage.setItem(key, value);
    } catch {}
  };

  const playAlarm = async () => {
    if (isAlarmPlaying) return;
    setIsAlarmPlaying(true);

    try {
      const sound = await generateAlarmTone();
      if (sound) {
        soundRef.current = sound;
        await sound.playAsync();

        alarmTimeoutRef.current = setTimeout(() => {
          stopAlarm();
        }, alarmDurationRef.current * 1000);
      }
    } catch {
      setIsAlarmPlaying(false);
    }
  };

  const stopAlarm = async () => {
    try {
      if (alarmTimeoutRef.current) {
        clearTimeout(alarmTimeoutRef.current);
        alarmTimeoutRef.current = null;
      }
      if (soundRef.current) {
        await soundRef.current.stopAsync();
        await soundRef.current.unloadAsync();
        soundRef.current = null;
      }
    } catch {}
    setIsAlarmPlaying(false);
  };

  const sendNotification = async (percent: number) => {
    if (Platform.OS === "web" || !Notifications) return;
    try {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: "Tank FULL",
          body: `Water tank is at ${percent}%. Consider turning off the pump.`,
          sound: true,
        },
        trigger: null,
      });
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

        sendNotification(data.percent);
        playAlarm();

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
    saveSetting("@alarm_enabled", value.toString());
    if (!value) stopAlarm();
    if (Platform.OS !== "web") {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
  };

  const selectDuration = (duration: number) => {
    setAlarmDuration(duration);
    saveSetting("@alarm_duration", duration.toString());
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
          <View style={styles.headerRight}>
            <Pressable onPress={() => setShowSettings(true)} hitSlop={12}>
              <Ionicons name="settings-outline" size={22} color="#8EA8C3" />
            </Pressable>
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
        </View>

        {isLoading ? (
          <View style={styles.centerContent}>
            <ActivityIndicator size="large" color="#0A84FF" />
            <Text style={styles.loadingText}>Connecting to device...</Text>
          </View>
        ) : isOffline && !tankData ? (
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
          <ScrollView
            style={styles.scrollView}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            <Animated.View style={[styles.progressWrap, pulseStyle]}>
              <CircularProgress
                percent={tankData.percent}
                status={getStatus(tankData.percent)}
              />
            </Animated.View>

            <View style={styles.statusRow}>
              <View style={styles.statusBadge}>
                <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
                <Ionicons name={getStatusIcon(status!) as any} size={18} color={statusColor} />
                <Text style={[styles.statusText, { color: statusColor }]}>{status}</Text>
              </View>
              {isOffline && (
                <View style={styles.offlineBadge}>
                  <Ionicons name="cloud-offline" size={14} color="#FF6B6B" />
                  <Text style={styles.offlineBadgeText}>Offline</Text>
                </View>
              )}
            </View>

            {isAlarmPlaying && (
              <Pressable
                onPress={stopAlarm}
                style={({ pressed }) => [
                  styles.stopAlarmButton,
                  pressed && { opacity: 0.8 },
                ]}
              >
                <Ionicons name="volume-mute" size={20} color="#FFF" />
                <Text style={styles.stopAlarmText}>Stop Alarm</Text>
              </Pressable>
            )}

            <View style={styles.cardsRow}>
              <View style={styles.card}>
                <View style={styles.cardIconWrap}>
                  <MaterialCommunityIcons name="ruler" size={22} color="#64D2FF" />
                </View>
                <Text style={styles.cardValue}>{tankData.distance} cm</Text>
                <Text style={styles.cardLabel}>Distance</Text>
              </View>

              <View style={styles.card}>
                <View style={styles.cardIconWrap}>
                  <Ionicons name="timer-outline" size={22} color="#FFD60A" />
                </View>
                <Text style={styles.cardValue}>5s</Text>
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
                    {alarmEnabled
                      ? `Sound + notification for ${alarmDuration}s`
                      : "Alerts disabled"}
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

            {alarmEnabled && (
              <View style={styles.durationCard}>
                <Text style={styles.durationTitle}>Alarm Duration</Text>
                <View style={styles.durationRow}>
                  {ALARM_DURATIONS.map((d) => (
                    <Pressable
                      key={d}
                      onPress={() => selectDuration(d)}
                      style={[
                        styles.durationChip,
                        alarmDuration === d && styles.durationChipActive,
                      ]}
                    >
                      <Text
                        style={[
                          styles.durationChipText,
                          alarmDuration === d && styles.durationChipTextActive,
                        ]}
                      >
                        {d}s
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            )}

            {lastUpdated && (
              <Text style={styles.lastUpdated}>
                Last updated: {lastUpdated.toLocaleTimeString()}
              </Text>
            )}
          </ScrollView>
        ) : null}
      </Animated.View>

      <Modal
        visible={showSettings}
        animationType="slide"
        transparent
        onRequestClose={() => setShowSettings(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { paddingBottom: insets.bottom + 20 }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Settings</Text>
              <Pressable onPress={() => setShowSettings(false)} hitSlop={12}>
                <Ionicons name="close" size={24} color="#8EA8C3" />
              </Pressable>
            </View>

            <View style={styles.settingItem}>
              <View style={styles.settingLeft}>
                <Ionicons name="wifi" size={20} color="#64D2FF" />
                <Text style={styles.settingLabel}>Device IP</Text>
              </View>
              <Text style={styles.settingValue}>{deviceIp}</Text>
            </View>

            <View style={styles.settingItem}>
              <View style={styles.settingLeft}>
                <Ionicons name="timer-outline" size={20} color="#FFD60A" />
                <Text style={styles.settingLabel}>Refresh Rate</Text>
              </View>
              <Text style={styles.settingValue}>5 seconds</Text>
            </View>

            <View style={styles.settingItem}>
              <View style={styles.settingLeft}>
                <Ionicons name="notifications" size={20} color="#FF9F0A" />
                <Text style={styles.settingLabel}>Alarm Sound</Text>
              </View>
              <Text style={styles.settingValue}>
                {alarmEnabled ? `${alarmDuration}s` : "Off"}
              </Text>
            </View>

            <View style={styles.settingItem}>
              <View style={styles.settingLeft}>
                <MaterialCommunityIcons name="water-percent" size={20} color="#30D158" />
                <Text style={styles.settingLabel}>Full Threshold</Text>
              </View>
              <Text style={styles.settingValue}>{"> 80%"}</Text>
            </View>

            <View style={styles.settingItem}>
              <View style={styles.settingLeft}>
                <Ionicons name="warning" size={20} color="#FF453A" />
                <Text style={styles.settingLabel}>Low Threshold</Text>
              </View>
              <Text style={styles.settingValue}>{"< 30%"}</Text>
            </View>

            <Pressable
              onPress={() => {
                setShowSettings(false);
                handleRefresh();
              }}
              style={({ pressed }) => [
                styles.settingsRefreshBtn,
                pressed && { opacity: 0.8 },
              ]}
            >
              <Feather name="refresh-cw" size={18} color="#FFF" />
              <Text style={styles.settingsRefreshText}>Refresh Now</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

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
    marginBottom: 20,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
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
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    alignItems: "center",
    gap: 16,
    paddingBottom: 20,
  },
  progressWrap: {
    marginTop: 4,
    marginBottom: 0,
  },
  circleCenter: {
    position: "absolute",
    justifyContent: "center",
    alignItems: "center",
  },
  percentText: {
    fontSize: 42,
    fontFamily: "Inter_700Bold",
  },
  percentLabel: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: "#8EA8C3",
    marginTop: 2,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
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
  offlineBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "rgba(255,107,107,0.15)",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
  },
  offlineBadgeText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#FF6B6B",
  },
  stopAlarmButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FF453A",
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderRadius: 14,
  },
  stopAlarmText: {
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
    color: "#FFFFFF",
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
    padding: 16,
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.04)",
  },
  cardIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.05)",
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 2,
  },
  cardValue: {
    fontSize: 18,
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
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.04)",
  },
  alarmLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    flex: 1,
  },
  alarmIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.05)",
    justifyContent: "center",
    alignItems: "center",
  },
  alarmTitle: {
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
    color: "#FFFFFF",
  },
  alarmSubtitle: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#5A7A9A",
    marginTop: 2,
  },
  durationCard: {
    width: "100%",
    backgroundColor: "#142638",
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.04)",
    gap: 12,
  },
  durationTitle: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: "#8EA8C3",
  },
  durationRow: {
    flexDirection: "row",
    gap: 8,
  },
  durationChip: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.05)",
    alignItems: "center",
  },
  durationChipActive: {
    backgroundColor: "rgba(10,132,255,0.25)",
    borderWidth: 1,
    borderColor: "#0A84FF",
  },
  durationChipText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: "#5A7A9A",
  },
  durationChipTextActive: {
    color: "#0A84FF",
  },
  lastUpdated: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#5A7A9A",
    marginTop: 2,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    justifyContent: "flex-end",
  },
  modalContent: {
    backgroundColor: "#142638",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    gap: 16,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  modalTitle: {
    fontSize: 20,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
  settingItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255,255,255,0.05)",
  },
  settingLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  settingLabel: {
    fontSize: 15,
    fontFamily: "Inter_500Medium",
    color: "#FFFFFF",
  },
  settingValue: {
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
    color: "#8EA8C3",
  },
  settingsRefreshBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#0A84FF",
    paddingVertical: 14,
    borderRadius: 14,
    marginTop: 4,
  },
  settingsRefreshText: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
    color: "#FFFFFF",
  },
});
