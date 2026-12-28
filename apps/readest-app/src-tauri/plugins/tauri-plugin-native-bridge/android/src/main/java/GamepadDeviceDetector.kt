package com.readest.native_bridge

import android.view.InputDevice

internal fun hasGamepadDevice(
    deviceIds: IntArray,
    deviceForId: (Int) -> Pair<String, Int>?,
): Boolean = deviceIds.any { deviceId ->
    val (name, sources) = deviceForId(deviceId) ?: return@any false
    // Some Redmi phones map a fingerprint gesture to BUTTON_C, giving the sensor SOURCE_GAMEPAD.
    if (name == "uinput-fpc") return@any false
    sources and InputDevice.SOURCE_GAMEPAD == InputDevice.SOURCE_GAMEPAD ||
        sources and InputDevice.SOURCE_JOYSTICK == InputDevice.SOURCE_JOYSTICK
}
