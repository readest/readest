package android.eink;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Stands in for the display class in iReader's firmware. */
public class EPDCDevice {
    public static final List<Integer> modes = Collections.synchronizedList(new ArrayList<>());

    public static void setForceNextPostMode(int mode) {
        modes.add(mode);
    }
}
