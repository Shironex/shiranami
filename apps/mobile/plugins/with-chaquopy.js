const { withProjectBuildGradle } = require('expo/config-plugins');

// modules/youtube-audio applies Chaquopy (Python for Android). Its Gradle
// plugin has to be on the root project's buildscript classpath, which prebuild
// writes from the template, so it is added here.
const CLASSPATH = "classpath('com.chaquo.python:gradle:17.2.0')";
const ANCHOR = "classpath('com.android.tools.build:gradle')";

module.exports = function withChaquopy(config) {
  return withProjectBuildGradle(config, gradle => {
    const { contents } = gradle.modResults;
    if (contents.includes(CLASSPATH)) return gradle;
    if (!contents.includes(ANCHOR)) {
      throw new Error('with-chaquopy: the Android Gradle plugin line is gone from build.gradle');
    }
    gradle.modResults.contents = contents.replace(ANCHOR, `${ANCHOR}\n    ${CLASSPATH}`);
    return gradle;
  });
};
