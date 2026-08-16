cmake_minimum_required(VERSION 3.22...3.29)

# ============================================================================
#  Church Bible Control - native OBS Studio plugin
# ----------------------------------------------------------------------------
#  Follows the obs-plugintemplate layout so it builds with the standard OBS
#  plugin toolchain on Windows, macOS and Linux. It links only against libobs
#  and obs-frontend-api - no OBS source modifications, no private headers.
#
#  Build (Windows):
#     cmake --preset windows-x64
#     cmake --build --preset windows-x64 --config RelWithDebInfo
#  See docs/BUILD-WINDOWS.md for the full walkthrough.
# ============================================================================

project(church-bible-control VERSION 1.0.0)

set(PLUGIN_AUTHOR "Church Bible Control contributors")
set(PLUGIN_WEBSITE "https://github.com/your-church/church-bible-control")
set(LINUX_MAINTAINER_EMAIL "media@yourchurch.example")

option(ENABLE_FRONTEND_API "Use the OBS frontend API" ON)
option(ENABLE_QT "Use Qt functionality" ON)

include(cmake/common/bootstrap.cmake OPTIONAL RESULT_VARIABLE _bootstrap)
if(NOT _bootstrap)
  # Standalone build (no obs-plugintemplate helpers present): locate the SDK
  # the plain way. This is the path most churches building from source take.
  message(STATUS "obs-plugintemplate helpers not found - using a standalone configuration")

  find_package(libobs REQUIRED)
  find_package(obs-frontend-api REQUIRED)
  find_package(Qt6 REQUIRED COMPONENTS Widgets Network)

  set(CMAKE_AUTOMOC ON)
  set(CMAKE_AUTOUIC ON)
  set(CMAKE_AUTORCC ON)
endif()

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(${PROJECT_NAME} MODULE)

target_sources(
  ${PROJECT_NAME}
  PRIVATE
    src/plugin-main.cpp
    src/service-process.cpp
    src/service-process.hpp
    src/api-client.cpp
    src/api-client.hpp
    src/bible-dock.cpp
    src/bible-dock.hpp
    src/obs-bridge.cpp
    src/obs-bridge.hpp
    src/plugin-support.hpp
)

target_include_directories(${PROJECT_NAME} PRIVATE src)

target_compile_definitions(
  ${PROJECT_NAME}
  PRIVATE
    PLUGIN_VERSION="${CMAKE_PROJECT_VERSION}"
    QT_NO_CAST_FROM_ASCII
)

target_link_libraries(
  ${PROJECT_NAME}
  PRIVATE
    OBS::libobs
    OBS::obs-frontend-api
    Qt6::Widgets
    Qt6::Network
)

if(OS_WINDOWS)
  # The service is a Node process; we spawn it detached from any console so no
  # terminal window flashes when OBS starts.
  target_compile_definitions(${PROJECT_NAME} PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
endif()

if(OS_MACOS)
  set_target_properties(${PROJECT_NAME} PROPERTIES BUNDLE TRUE)
endif()

set_target_properties(
  ${PROJECT_NAME}
  PROPERTIES
    AUTOMOC ON
    AUTOUIC ON
    AUTORCC ON
    PREFIX ""
)

# ----------------------------------------------------------------------------
#  Runtime payload
#
#  The plugin ships the Node service and the web UI inside its own data
#  directory, so installing the plugin installs everything. Nothing is fetched
#  at runtime.
# ----------------------------------------------------------------------------
install(
  DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}/../server
  DESTINATION "${CMAKE_INSTALL_DATAROOTDIR}/obs/obs-plugins/${PROJECT_NAME}/service"
)
install(
  DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}/../web
  DESTINATION "${CMAKE_INSTALL_DATAROOTDIR}/obs/obs-plugins/${PROJECT_NAME}/service"
)
install(
  DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}/../bibles
  DESTINATION "${CMAKE_INSTALL_DATAROOTDIR}/obs/obs-plugins/${PROJECT_NAME}/service"
  PATTERN "*.db" EXCLUDE
)
install(
  FILES ${CMAKE_CURRENT_SOURCE_DIR}/../package.json
  DESTINATION "${CMAKE_INSTALL_DATAROOTDIR}/obs/obs-plugins/${PROJECT_NAME}/service"
)

if(_bootstrap)
  include(cmake/common/finalize.cmake OPTIONAL)
endif()
