import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  StyleSheet,
  Text,
  View,
  Pressable,
  Platform,
  Switch,
  ActivityIndicator,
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
} from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";
import AsyncStorage from "@react-native-async-storage/async-storage";

const ALARM_DURATIONS = [5, 10, 15, 20, 30];

const ALARM_TONES = [
  { id: "alarm_clock", label: "Alarm Clock", uri: "https://actions.google.com/sounds/v1/alarms/alarm_clock.ogg" },
  { id: "beep", label: "Digital Beep", uri: "https://actions.google.com/sounds/v1/alarms/beep_short.ogg" },
  { id: "bugle", label: "Bugle", uri: "https://actions.google.com/sounds/v1/alarms/bugle_tune.ogg" },
  { id: "mechanical", label: "Mechanical", uri: "https://actions.google.com/sounds/v1/alarms/mechanical_clock_ring.ogg" },
];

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
  timestamp?: number;
}

type TankStatus = "LOW" | "OK" | "FULL";
type ConnectionState = "connecting" | "connected" | "disconnected";

function getStatus(percent: number): TankStatus {
  if (percent > 80) return "FULL";
  if (percent >= 30) return "OK";
  return "LOW";
}

function getStatusColor(status: TankStatus): string {
  switch (status) {
    case "LOW": return "#FF453A";
    case "OK": return "#30D158";
    case "FULL": return "#0A84FF";
  }
}

function getStatusIcon(status: TankStatus): string {
  switch (status) {
    case "LOW": return "alert-circle";
    case "OK": return "checkmark-circle";
    case "FULL": return "water";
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
        <Circle cx={size / 2} cy={size / 2} r={radius} stroke="rgba(255,255,255,0.06)" strokeWidth={strokeWidth} fill="none" />
        <Circle cx={size / 2} cy={size / 2} r={radius} stroke={color} strokeWidth={strokeWidth} fill="none" strokeDasharray={circumference} strokeDashoffset={strokeDashoffset} strokeLinecap="round" />
      </Svg>
      <View style={styles.circleCenter}>
        <Text style={[styles.percentText, { color }]}>{percent}%</Text>
        <Text style={styles.percentLabel}>Tank Level</Text>
      </View>
    </View>
  );
}

function getWsUrl(): string {
  if (Platform.OS === "web" && typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      return "ws://localhost:5000/ws/tank";
    }
  }
  const domain = process.env.EXPO_PUBLIC_DOMAIN;
  if (!domain) return "ws://localhost:5000/ws/tank";
  const cleanDomain = domain.replace(/:.*$/, "");
  return `wss://${cleanDomain}/ws/tank`;
}

export default function TankMonitorScreen() {
  const insets = useSafeAreaInsets();
  const [tankData, setTankData] = useState<TankData | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>("connecting");
  const [mqttConnected, setMqttConnected] = useState(false);
  const [alarmEnabled, setAlarmEnabled] = useState(true);
  const [lowAlertEnabled, setLowAlertEnabled] = useState(true);
  const [alarmDuration, setAlarmDuration] = useState(10);
  const [selectedTone, setSelectedTone] = useState("alarm_clock");
  const [isAlarmPlaying, setIsAlarmPlaying] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showTonePicker, setShowTonePicker] = useState(false);

  const lastAlertedFull = useRef(false);
  const lastAlertedLow = useRef(false);
  const alarmEnabledRef = useRef(alarmEnabled);
  const lowAlertEnabledRef = useRef(lowAlertEnabled);
  const alarmDurationRef = useRef(alarmDuration);
  const selectedToneRef = useRef(selectedTone);
  const soundRef = useRef<Audio.Sound | null>(null);
  const alarmTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isAlarmPlayingRef = useRef(false);

  useEffect(() => { alarmEnabledRef.current = alarmEnabled; }, [alarmEnabled]);
  useEffect(() => { lowAlertEnabledRef.current = lowAlertEnabled; }, [lowAlertEnabled]);
  useEffect(() => { alarmDurationRef.current = alarmDuration; }, [alarmDuration]);
  useEffect(() => { selectedToneRef.current = selectedTone; }, [selectedTone]);

  const pulseAnim = useSharedValue(1);
  const fadeAnim = useSharedValue(0);

  useEffect(() => {
    fadeAnim.value = withTiming(1, { duration: 600 });
    loadSettings();
    requestNotificationPermission();
    connectWebSocket();

    return () => {
      stopAlarm();
      if (wsRef.current) wsRef.current.close();
      if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
    };
  }, []);

  const requestNotificationPermission = async () => {
    if (Platform.OS === "web" || !Notifications) return;
    try {
      await Notifications.requestPermissionsAsync();
    } catch {}
  };

  const connectWebSocket = () => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;

    setConnectionState("connecting");
    const url = getWsUrl();
    console.log("Connecting to WebSocket:", url);

    try {
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        console.log("WebSocket connected");
        setConnectionState("connected");
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          handleWsMessage(msg);
        } catch {}
      };

      ws.onclose = () => {
        console.log("WebSocket closed, reconnecting...");
        setConnectionState("disconnected");
        wsRef.current = null;
        reconnectTimeoutRef.current = setTimeout(() => {
          connectWebSocket();
        }, 3000);
      };

      ws.onerror = () => {
        console.log("WebSocket error");
      };
    } catch {
      setConnectionState("disconnected");
      reconnectTimeoutRef.current = setTimeout(() => {
        connectWebSocket();
      }, 3000);
    }
  };

  const handleWsMessage = (msg: any) => {
    if (msg.type === "connection") {
      setMqttConnected(msg.mqttConnected);
      if (msg.data) {
        setTankData(msg.data);
        setLastUpdated(new Date());
        checkAlerts(msg.data.percent);
      }
    }

    if (msg.type === "tank_update" && msg.data) {
      setTankData(msg.data);
      setMqttConnected(true);
      setLastUpdated(new Date());
      checkAlerts(msg.data.percent);
    }

    if (msg.type === "tank_status") {
      if (msg.status === "FULL" && alarmEnabledRef.current) {
        triggerFullAlert(100);
      }
    }
  };

  const checkAlerts = (percent: number) => {
    if (percent > 80 && alarmEnabledRef.current && !lastAlertedFull.current) {
      lastAlertedFull.current = true;
      triggerFullAlert(percent);
    } else if (percent <= 80) {
      lastAlertedFull.current = false;
    }

    if (percent < 30 && lowAlertEnabledRef.current && !lastAlertedLow.current) {
      lastAlertedLow.current = true;
      triggerLowAlert(percent);
    } else if (percent >= 30) {
      lastAlertedLow.current = false;
    }
  };

  const triggerFullAlert = (percent: number) => {
    if (Platform.OS !== "web") {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    }
    sendNotification("Tank FULL", `Water tank is at ${percent}%. Consider turning off the pump.`);
    playAlarm();
    pulseAnim.value = withRepeat(
      withSequence(withTiming(1.08, { duration: 300 }), withTiming(1, { duration: 300 })),
      3, true
    );
  };

  const triggerLowAlert = (percent: number) => {
    if (Platform.OS !== "web") {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    }
    sendNotification("Tank LOW", `Water tank is at ${percent}%. Water level is critically low!`);
  };

  const loadSettings = async () => {
    try {
      const [savedAlarm, savedLowAlert, savedDuration, savedTone] = await Promise.all([
        AsyncStorage.getItem("@alarm_enabled"),
        AsyncStorage.getItem("@low_alert_enabled"),
        AsyncStorage.getItem("@alarm_duration"),
        AsyncStorage.getItem("@alarm_tone"),
      ]);
      if (savedAlarm !== null) setAlarmEnabled(savedAlarm === "true");
      if (savedLowAlert !== null) setLowAlertEnabled(savedLowAlert === "true");
      if (savedDuration !== null) setAlarmDuration(parseInt(savedDuration, 10));
      if (savedTone !== null) setSelectedTone(savedTone);
    } catch {}
  };

  const saveSetting = async (key: string, value: string) => {
    try { await AsyncStorage.setItem(key, value); } catch {}
  };

  const playAlarm = async () => {
    if (isAlarmPlayingRef.current) return;
    isAlarmPlayingRef.current = true;
    setIsAlarmPlaying(true);

    try {
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true,
        staysActiveInBackground: true,
        shouldDuckAndroid: false,
      });

      const tone = ALARM_TONES.find((t) => t.id === selectedToneRef.current) || ALARM_TONES[0];
      const { sound } = await Audio.Sound.createAsync(
        { uri: tone.uri },
        { shouldPlay: true, isLooping: true, volume: 1.0 }
      );
      soundRef.current = sound;

      alarmTimeoutRef.current = setTimeout(() => {
        stopAlarm();
      }, alarmDurationRef.current * 1000);
    } catch {
      isAlarmPlayingRef.current = false;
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
    isAlarmPlayingRef.current = false;
    setIsAlarmPlaying(false);
  };

  const previewTone = async (toneId: string) => {
    try {
      await stopAlarm();
      const tone = ALARM_TONES.find((t) => t.id === toneId);
      if (!tone) return;

      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true,
        staysActiveInBackground: false,
        shouldDuckAndroid: false,
      });

      const { sound } = await Audio.Sound.createAsync(
        { uri: tone.uri },
        { shouldPlay: true, volume: 1.0 }
      );
      soundRef.current = sound;
      setTimeout(async () => {
        try {
          if (soundRef.current) {
            await soundRef.current.stopAsync();
            await soundRef.current.unloadAsync();
            soundRef.current = null;
          }
        } catch {}
      }, 3000);
    } catch {}
  };

  const sendNotification = async (title: string, body: string) => {
    if (Platform.OS === "web" || !Notifications) return;
    try {
      await Notifications.scheduleNotificationAsync({
        content: { title, body, sound: true },
        trigger: null,
      });
    } catch {}
  };

  const toggleAlarm = (value: boolean) => {
    setAlarmEnabled(value);
    saveSetting("@alarm_enabled", value.toString());
    if (!value) stopAlarm();
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  };

  const toggleLowAlert = (value: boolean) => {
    setLowAlertEnabled(value);
    saveSetting("@low_alert_enabled", value.toString());
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  };

  const selectDuration = (duration: number) => {
    setAlarmDuration(duration);
    saveSetting("@alarm_duration", duration.toString());
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  };

  const selectTone = (toneId: string) => {
    setSelectedTone(toneId);
    saveSetting("@alarm_tone", toneId);
    previewTone(toneId);
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  };

  const containerStyle = useAnimatedStyle(() => ({ opacity: fadeAnim.value }));
  const pulseStyle = useAnimatedStyle(() => ({ transform: [{ scale: pulseAnim.value }] }));

  const status = tankData ? getStatus(tankData.percent) : null;
  const statusColor = status ? getStatusColor(status) : "#5A7A9A";
  const selectedToneLabel = ALARM_TONES.find((t) => t.id === selectedTone)?.label || "Alarm Clock";

  const webTopInset = Platform.OS === "web" ? 67 : 0;
  const webBottomInset = Platform.OS === "web" ? 34 : 0;

  const connectionBadge = () => {
    if (connectionState === "connecting") {
      return (
        <View style={[styles.connBadge, { backgroundColor: "rgba(255,214,10,0.15)" }]}>
          <ActivityIndicator size={12} color="#FFD60A" />
          <Text style={[styles.connBadgeText, { color: "#FFD60A" }]}>Connecting</Text>
        </View>
      );
    }
    if (connectionState === "connected" && mqttConnected) {
      return (
        <View style={[styles.connBadge, { backgroundColor: "rgba(48,209,88,0.15)" }]}>
          <View style={[styles.liveDot, { backgroundColor: "#30D158" }]} />
          <Text style={[styles.connBadgeText, { color: "#30D158" }]}>Live</Text>
        </View>
      );
    }
    if (connectionState === "connected" && !mqttConnected) {
      return (
        <View style={[styles.connBadge, { backgroundColor: "rgba(255,214,10,0.15)" }]}>
          <Ionicons name="cloud-outline" size={12} color="#FFD60A" />
          <Text style={[styles.connBadgeText, { color: "#FFD60A" }]}>Waiting for MQTT</Text>
        </View>
      );
    }
    return (
      <Pressable onPress={connectWebSocket}>
        <View style={[styles.connBadge, { backgroundColor: "rgba(255,107,107,0.15)" }]}>
          <Ionicons name="cloud-offline" size={12} color="#FF6B6B" />
          <Text style={[styles.connBadgeText, { color: "#FF6B6B" }]}>Disconnected</Text>
        </View>
      </Pressable>
    );
  };

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <Animated.View
        style={[
          styles.content,
          containerStyle,
          { paddingTop: insets.top + webTopInset + 16, paddingBottom: insets.bottom + webBottomInset + 16 },
        ]}
      >
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <MaterialCommunityIcons name="water-pump" size={26} color="#0A84FF" />
            <Text style={styles.headerTitle}>Tank Monitor</Text>
          </View>
          <View style={styles.headerRight}>
            {connectionBadge()}
            <Pressable onPress={() => setShowSettings(true)} hitSlop={12}>
              <Ionicons name="settings-outline" size={22} color="#8EA8C3" />
            </Pressable>
          </View>
        </View>

        {!tankData && connectionState === "connecting" ? (
          <View style={styles.centerContent}>
            <ActivityIndicator size="large" color="#0A84FF" />
            <Text style={styles.loadingText}>Connecting to MQTT broker...</Text>
          </View>
        ) : !tankData && connectionState === "disconnected" ? (
          <View style={styles.centerContent}>
            <View style={styles.offlineIconWrap}>
              <Ionicons name="cloud-offline" size={56} color="#FF6B6B" />
            </View>
            <Text style={styles.offlineTitle}>Connection Lost</Text>
            <Text style={styles.offlineSubtitle}>Cannot reach the server</Text>
            <Text style={styles.offlineHint}>The app will reconnect automatically. You can also tap the badge above to retry.</Text>
          </View>
        ) : !tankData ? (
          <View style={styles.centerContent}>
            <View style={styles.waitingIconWrap}>
              <MaterialCommunityIcons name="water-pump" size={56} color="#0A84FF" />
            </View>
            <Text style={styles.waitingTitle}>Waiting for Data</Text>
            <Text style={styles.waitingSubtitle}>Connected to broker. Waiting for your ESP8266 to publish tank data...</Text>
          </View>
        ) : (
          <ScrollView style={styles.scrollView} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
            <Animated.View style={[styles.progressWrap, pulseStyle]}>
              <CircularProgress percent={tankData.percent} status={getStatus(tankData.percent)} />
            </Animated.View>

            <View style={styles.statusRow}>
              <View style={styles.statusBadge}>
                <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
                <Ionicons name={getStatusIcon(status!) as any} size={18} color={statusColor} />
                <Text style={[styles.statusText, { color: statusColor }]}>{status}</Text>
              </View>
            </View>

            {isAlarmPlaying && (
              <Pressable onPress={stopAlarm} style={({ pressed }) => [styles.stopAlarmButton, pressed && { opacity: 0.8 }]}>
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
                  <MaterialCommunityIcons name="access-point" size={22} color="#30D158" />
                </View>
                <Text style={styles.cardValue}>MQTT</Text>
                <Text style={styles.cardLabel}>Real-time</Text>
              </View>
            </View>

            <View style={styles.alarmCard}>
              <View style={styles.alarmLeft}>
                <View style={styles.alarmIconWrap}>
                  <Ionicons name={alarmEnabled ? "notifications" : "notifications-off"} size={22} color={alarmEnabled ? "#FFD60A" : "#5A7A9A"} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.alarmTitle}>Full Tank Alert</Text>
                  <Text style={styles.alarmSubtitle}>{alarmEnabled ? `${selectedToneLabel} for ${alarmDuration}s` : "Alerts disabled"}</Text>
                </View>
              </View>
              <Switch value={alarmEnabled} onValueChange={toggleAlarm} trackColor={{ false: "#1E3A54", true: "rgba(10,132,255,0.4)" }} thumbColor={alarmEnabled ? "#0A84FF" : "#5A7A9A"} />
            </View>

            <View style={styles.alarmCard}>
              <View style={styles.alarmLeft}>
                <View style={[styles.alarmIconWrap, { backgroundColor: "rgba(255,69,58,0.1)" }]}>
                  <Ionicons name={lowAlertEnabled ? "water" : "water-outline"} size={22} color={lowAlertEnabled ? "#FF453A" : "#5A7A9A"} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.alarmTitle}>Low Water Alert</Text>
                  <Text style={styles.alarmSubtitle}>{lowAlertEnabled ? "Notification when below 30%" : "Alerts disabled"}</Text>
                </View>
              </View>
              <Switch value={lowAlertEnabled} onValueChange={toggleLowAlert} trackColor={{ false: "#1E3A54", true: "rgba(255,69,58,0.4)" }} thumbColor={lowAlertEnabled ? "#FF453A" : "#5A7A9A"} />
            </View>

            {alarmEnabled && (
              <>
                <View style={styles.durationCard}>
                  <Text style={styles.durationTitle}>Alarm Duration</Text>
                  <View style={styles.durationRow}>
                    {ALARM_DURATIONS.map((d) => (
                      <Pressable key={d} onPress={() => selectDuration(d)} style={[styles.durationChip, alarmDuration === d && styles.durationChipActive]}>
                        <Text style={[styles.durationChipText, alarmDuration === d && styles.durationChipTextActive]}>{d}s</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <Pressable onPress={() => setShowTonePicker(true)} style={({ pressed }) => [styles.toneCard, pressed && { opacity: 0.8 }]}>
                  <View style={styles.alarmLeft}>
                    <View style={styles.alarmIconWrap}>
                      <Ionicons name="musical-notes" size={22} color="#FF9F0A" />
                    </View>
                    <View>
                      <Text style={styles.alarmTitle}>Alarm Tone</Text>
                      <Text style={styles.alarmSubtitle}>{selectedToneLabel}</Text>
                    </View>
                  </View>
                  <Ionicons name="chevron-forward" size={20} color="#5A7A9A" />
                </Pressable>
              </>
            )}

            {lastUpdated && (
              <Text style={styles.lastUpdated}>Last updated: {lastUpdated.toLocaleTimeString()}</Text>
            )}
          </ScrollView>
        )}
      </Animated.View>

      <Modal visible={showTonePicker} animationType="slide" transparent onRequestClose={() => setShowTonePicker(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { paddingBottom: insets.bottom + 20 }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Choose Alarm Tone</Text>
              <Pressable onPress={() => setShowTonePicker(false)} hitSlop={12}>
                <Ionicons name="close" size={24} color="#8EA8C3" />
              </Pressable>
            </View>
            {ALARM_TONES.map((tone) => (
              <Pressable
                key={tone.id}
                onPress={() => selectTone(tone.id)}
                style={({ pressed }) => [styles.toneItem, pressed && { opacity: 0.7 }]}
              >
                <View style={styles.toneItemLeft}>
                  <Ionicons name="musical-note" size={20} color={selectedTone === tone.id ? "#0A84FF" : "#5A7A9A"} />
                  <Text style={[styles.toneItemText, selectedTone === tone.id && { color: "#0A84FF" }]}>{tone.label}</Text>
                </View>
                {selectedTone === tone.id && <Ionicons name="checkmark-circle" size={22} color="#0A84FF" />}
              </Pressable>
            ))}
          </View>
        </View>
      </Modal>

      <Modal visible={showSettings} animationType="slide" transparent onRequestClose={() => setShowSettings(false)}>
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
                <MaterialCommunityIcons name="access-point" size={20} color="#30D158" />
                <Text style={styles.settingLabel}>Connection</Text>
              </View>
              <Text style={[styles.settingValue, { color: mqttConnected ? "#30D158" : "#FF6B6B" }]}>{mqttConnected ? "MQTT Live" : "Waiting"}</Text>
            </View>

            <View style={styles.settingItem}>
              <View style={styles.settingLeft}>
                <Ionicons name="server" size={20} color="#64D2FF" />
                <Text style={styles.settingLabel}>Broker</Text>
              </View>
              <Text style={styles.settingValue}>HiveMQ Cloud</Text>
            </View>

            <View style={styles.settingItem}>
              <View style={styles.settingLeft}>
                <Ionicons name="notifications" size={20} color="#FF9F0A" />
                <Text style={styles.settingLabel}>Full Alert</Text>
              </View>
              <Text style={styles.settingValue}>{alarmEnabled ? `${selectedToneLabel}, ${alarmDuration}s` : "Off"}</Text>
            </View>

            <View style={styles.settingItem}>
              <View style={styles.settingLeft}>
                <Ionicons name="water" size={20} color="#FF453A" />
                <Text style={styles.settingLabel}>Low Alert</Text>
              </View>
              <Text style={styles.settingValue}>{lowAlertEnabled ? "On (< 30%)" : "Off"}</Text>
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
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#0C1B2A" },
  content: { flex: 1, paddingHorizontal: 20 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 20 },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 10 },
  headerRight: { flexDirection: "row", alignItems: "center", gap: 12 },
  headerTitle: { fontSize: 24, fontFamily: "Inter_700Bold", color: "#FFFFFF" },
  connBadge: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16 },
  connBadgeText: { fontSize: 11, fontFamily: "Inter_600SemiBold" },
  liveDot: { width: 6, height: 6, borderRadius: 3 },
  centerContent: { flex: 1, justifyContent: "center", alignItems: "center", gap: 12 },
  loadingText: { fontSize: 16, fontFamily: "Inter_500Medium", color: "#8EA8C3", marginTop: 8 },
  offlineIconWrap: { width: 100, height: 100, borderRadius: 50, backgroundColor: "rgba(255,107,107,0.1)", justifyContent: "center", alignItems: "center", marginBottom: 8 },
  offlineTitle: { fontSize: 22, fontFamily: "Inter_700Bold", color: "#FF6B6B" },
  offlineSubtitle: { fontSize: 14, fontFamily: "Inter_400Regular", color: "#8EA8C3", textAlign: "center" },
  offlineHint: { fontSize: 13, fontFamily: "Inter_400Regular", color: "#5A7A9A", textAlign: "center", paddingHorizontal: 32, lineHeight: 20 },
  waitingIconWrap: { width: 100, height: 100, borderRadius: 50, backgroundColor: "rgba(10,132,255,0.1)", justifyContent: "center", alignItems: "center", marginBottom: 8 },
  waitingTitle: { fontSize: 22, fontFamily: "Inter_700Bold", color: "#0A84FF" },
  waitingSubtitle: { fontSize: 14, fontFamily: "Inter_400Regular", color: "#8EA8C3", textAlign: "center", paddingHorizontal: 32, lineHeight: 20 },
  scrollView: { flex: 1 },
  scrollContent: { alignItems: "center", gap: 14, paddingBottom: 20 },
  progressWrap: { marginTop: 4, marginBottom: 0 },
  circleCenter: { position: "absolute", justifyContent: "center", alignItems: "center" },
  percentText: { fontSize: 42, fontFamily: "Inter_700Bold" },
  percentLabel: { fontSize: 13, fontFamily: "Inter_500Medium", color: "#8EA8C3", marginTop: 2 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  statusBadge: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "rgba(255,255,255,0.05)", paddingHorizontal: 18, paddingVertical: 10, borderRadius: 24 },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: 16, fontFamily: "Inter_700Bold", letterSpacing: 1 },
  stopAlarmButton: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "#FF453A", paddingVertical: 12, paddingHorizontal: 24, borderRadius: 14 },
  stopAlarmText: { fontSize: 15, fontFamily: "Inter_600SemiBold", color: "#FFFFFF" },
  cardsRow: { flexDirection: "row", gap: 12, width: "100%" },
  card: { flex: 1, backgroundColor: "#142638", borderRadius: 18, padding: 16, alignItems: "center", gap: 6, borderWidth: 1, borderColor: "rgba(255,255,255,0.04)" },
  cardIconWrap: { width: 40, height: 40, borderRadius: 12, backgroundColor: "rgba(255,255,255,0.05)", justifyContent: "center", alignItems: "center", marginBottom: 2 },
  cardValue: { fontSize: 18, fontFamily: "Inter_700Bold", color: "#FFFFFF" },
  cardLabel: { fontSize: 12, fontFamily: "Inter_500Medium", color: "#5A7A9A" },
  alarmCard: { width: "100%", backgroundColor: "#142638", borderRadius: 18, padding: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderWidth: 1, borderColor: "rgba(255,255,255,0.04)" },
  alarmLeft: { flexDirection: "row", alignItems: "center", gap: 12, flex: 1 },
  alarmIconWrap: { width: 40, height: 40, borderRadius: 12, backgroundColor: "rgba(255,255,255,0.05)", justifyContent: "center", alignItems: "center" },
  alarmTitle: { fontSize: 15, fontFamily: "Inter_600SemiBold", color: "#FFFFFF" },
  alarmSubtitle: { fontSize: 12, fontFamily: "Inter_400Regular", color: "#5A7A9A", marginTop: 2 },
  durationCard: { width: "100%", backgroundColor: "#142638", borderRadius: 18, padding: 16, borderWidth: 1, borderColor: "rgba(255,255,255,0.04)", gap: 12 },
  durationTitle: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: "#8EA8C3" },
  durationRow: { flexDirection: "row", gap: 8 },
  durationChip: { flex: 1, paddingVertical: 10, borderRadius: 12, backgroundColor: "rgba(255,255,255,0.05)", alignItems: "center" },
  durationChipActive: { backgroundColor: "rgba(10,132,255,0.25)", borderWidth: 1, borderColor: "#0A84FF" },
  durationChipText: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: "#5A7A9A" },
  durationChipTextActive: { color: "#0A84FF" },
  toneCard: { width: "100%", backgroundColor: "#142638", borderRadius: 18, padding: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderWidth: 1, borderColor: "rgba(255,255,255,0.04)" },
  lastUpdated: { fontSize: 12, fontFamily: "Inter_400Regular", color: "#5A7A9A", marginTop: 2 },
  modalOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "flex-end" },
  modalContent: { backgroundColor: "#142638", borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24, gap: 12 },
  modalHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 4 },
  modalTitle: { fontSize: 20, fontFamily: "Inter_700Bold", color: "#FFFFFF" },
  toneItem: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.05)" },
  toneItemLeft: { flexDirection: "row", alignItems: "center", gap: 12 },
  toneItemText: { fontSize: 16, fontFamily: "Inter_500Medium", color: "#FFFFFF" },
  settingItem: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.05)" },
  settingLeft: { flexDirection: "row", alignItems: "center", gap: 12 },
  settingLabel: { fontSize: 15, fontFamily: "Inter_500Medium", color: "#FFFFFF" },
  settingValue: { fontSize: 15, fontFamily: "Inter_600SemiBold", color: "#8EA8C3" },
});
